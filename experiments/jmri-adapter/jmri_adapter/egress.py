# SPDX-License-Identifier: MIT
"""Detect and deny network socket attempts inside retrieval sidecars."""

from __future__ import annotations

import array
import errno
import fcntl
import os
import platform
import select
import socket
import struct
import threading

from .protocol import ErrorCode, JMRIError

# machine -> (audit arch, socket syscall, seccomp syscall, io_uring_setup syscall)
_ARCHES = {
    "x86_64": (0xC000003E, 41, 317, 425),
    "aarch64": (0xC00000B7, 198, 277, 425),
}

# seccomp_notif: id, pid, flags, followed by seccomp_data (nr, arch, ip, args[6]).
_NOTIF = struct.Struct("=QIiI4xQ6Q")
_RESP = struct.Struct("=QqiI")


def _ioc(direction: int, nr: int, size: int) -> int:
    return (direction << 30) | (size << 16) | (ord("!") << 8) | nr


_RECV = _ioc(3, 0, _NOTIF.size)
_SEND = _ioc(3, 1, _RESP.size)

_LAUNCHER = r"""
import ctypes, os, socket, sys

channel_fd = int(sys.argv[1])
arch, nr_socket, nr_seccomp, nr_uring = map(int, sys.argv[2:6])
command = sys.argv[6:]

LD, JEQ, JGE, RET = 0x20, 0x15, 0x35, 0x06
ALLOW, NOTIFY, KILL = 0x7FFF0000, 0x7FC00000, 0x80000000
DENY = 0x00050000 | 1

# Only Unix-domain and netlink sockets are allowed. Creating any other socket
# notifies the adapter, which records the attempt and denies it.
prog = [
    (LD,  0, 0, 4),           # 0: arch
    (JEQ, 1, 0, arch),        # 1
    (RET, 0, 0, KILL),        # 2
    (LD,  0, 0, 0),           # 3: syscall number
    (JGE, 0, 1, 0x40000000),  # 4: reject x32 ABI
    (RET, 0, 0, KILL),        # 5
    (JEQ, 3, 0, nr_socket),   # 6 -> 10
    (JEQ, 0, 1, nr_uring),    # 7 -> 9
    (RET, 0, 0, DENY),        # 8: io_uring could bypass the socket filter
    (RET, 0, 0, ALLOW),       # 9
    (LD,  0, 0, 16),          # 10: socket domain
    (JEQ, 2, 0, 1),           # 11: AF_UNIX -> 14
    (JEQ, 1, 0, 16),          # 12: AF_NETLINK -> 14
    (RET, 0, 0, NOTIFY),      # 13
    (RET, 0, 0, ALLOW),       # 14
]

class Filter(ctypes.Structure):
    _fields_ = [("code", ctypes.c_ushort), ("jt", ctypes.c_ubyte),
                ("jf", ctypes.c_ubyte), ("k", ctypes.c_uint)]

class Program(ctypes.Structure):
    _fields_ = [("len", ctypes.c_ushort), ("filter", ctypes.POINTER(Filter))]

libc = ctypes.CDLL(None, use_errno=True)
libc.syscall.restype = ctypes.c_long
filters = (Filter * len(prog))(*(Filter(*p) for p in prog))
program = Program(len(prog), filters)

if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS
    os._exit(125)
# SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER
listener = libc.syscall(ctypes.c_long(nr_seccomp), ctypes.c_uint(1),
                        ctypes.c_uint(8), ctypes.byref(program))
if listener < 0:
    os._exit(125)

channel = socket.socket(fileno=channel_fd)
socket.send_fds(channel, [b"1"], [listener])
channel.close()
os.close(listener)
os.execv(command[0], command)
"""


class EgressMonitor:
    """Parent-side supervisor for one sidecar invocation."""

    def __init__(self) -> None:
        machine = platform.machine()
        if machine not in _ARCHES or not os.path.isfile("/usr/bin/python3"):
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "isolation_unavailable")
        self._arch = _ARCHES[machine]
        self._parent, self._child = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self._listener: int | None = None
        self._stop_r, self._stop_w = os.pipe()
        self._attempted = False
        self._failed = False
        self._received = False
        self._thread = threading.Thread(target=self._watch, daemon=True)
        self._started = False

    @property
    def child_fd(self) -> int:
        return self._child.fileno()

    def wrap(self, command: list[str]) -> list[str]:
        return [
            "/usr/bin/python3", "-I", "-S", "-c", _LAUNCHER,
            str(self.child_fd), *(str(v) for v in self._arch), *command,
        ]

    def start(self) -> None:
        self._child.close()
        self._thread.start()
        self._started = True

    def _handle(self) -> None:
        assert self._listener is not None
        buf = bytearray(_NOTIF.size)
        try:
            fcntl.ioctl(self._listener, _RECV, buf, True)
        except OSError as exc:
            if exc.errno in (errno.ENOENT, errno.EINTR, errno.EAGAIN):
                return
            raise
        self._attempted = True
        notif_id = _NOTIF.unpack(buf)[0]
        response = _RESP.pack(notif_id, 0, -errno.EPERM, 0)
        try:
            fcntl.ioctl(self._listener, _SEND, response)
        except OSError as exc:
            if exc.errno not in (errno.ENOENT, errno.EINTR):
                raise

    def _receive(self) -> None:
        data, fds, _, _ = socket.recv_fds(self._parent, 1, 1)
        if not data or len(fds) != 1:
            for fd in fds:
                os.close(fd)
            self._failed = True
            return
        self._listener = fds[0]
        os.set_inheritable(self._listener, False)
        self._received = True

    def _watch(self) -> None:
        try:
            while True:
                watched = [self._stop_r]
                if self._listener is not None:
                    watched.append(self._listener)
                elif not self._failed:
                    watched.append(self._parent)
                ready, _, _ = select.select(watched, [], [])

                if self._listener is None and not self._failed and self._parent in ready:
                    self._receive()
                    continue

                if self._listener is not None:
                    poller = select.poll()
                    poller.register(self._listener, select.POLLIN)
                    events = poller.poll(0)
                    flags = events[0][1] if events else 0
                    if flags & select.POLLIN:
                        self._handle()
                        continue
                    if flags & (select.POLLHUP | select.POLLERR | select.POLLNVAL):
                        if self._stop_r in ready:
                            return
                        select.select([self._stop_r], [], [])
                        return

                if self._stop_r in ready:
                    return
        except Exception:
            self._failed = True

    def finish(self) -> None:
        """Stop monitoring and raise if an attempt occurred or monitoring failed."""
        if self._started:
            os.write(self._stop_w, b"1")
            self._thread.join(timeout=5)
            if self._thread.is_alive():
                self._failed = True
        if self._attempted:
            raise JMRIError(ErrorCode.BACKEND_POLICY_VIOLATION, "egress_attempt")
        if self._failed or not self._received:
            raise JMRIError(ErrorCode.BACKEND_UNAVAILABLE, "isolation_unavailable")

    @property
    def attempted(self) -> bool:
        return self._attempted

    def close(self) -> None:
        for s in (self._parent, self._child):
            try:
                s.close()
            except OSError:
                pass
        if self._listener is not None:
            os.close(self._listener)
            self._listener = None
        for name in ("_stop_r", "_stop_w"):
            fd = getattr(self, name)
            if fd is not None:
                os.close(fd)
                setattr(self, name, None)
