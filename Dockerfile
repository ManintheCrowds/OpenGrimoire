# Keep this tag aligned with .nvmrc. 22.24.0 is the 2026-12-07 Node.js security release.
FROM node:22.24.0-alpine AS base

# Install dependencies only when needed
FROM base AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

# Copy package files
COPY package.json package-lock.json* ./
RUN npm ci --only=production

# Rebuild the source code only when needed
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Set environment variables for build
ENV NEXT_TELEMETRY_DISABLED 1
ENV NODE_ENV production

# Build application
RUN npm run build

# Production image, copy all the files and run next
FROM base AS runner
WORKDIR /app

ENV NODE_ENV production
ENV NEXT_TELEMETRY_DISABLED 1

# Create nextjs user
RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Copy built application
COPY --from=builder /app/public ./public
# Server-only brain-map data; served exclusively by the authenticated API.
COPY --from=builder --chown=nextjs:nodejs /app/server-data/brain-map ./server-data/brain-map
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# Loopback-by-default launcher (see scripts/lib/bind-host.mjs).
COPY --from=builder --chown=nextjs:nodejs /app/scripts/serve.mjs ./scripts/serve.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/lib/bind-host.mjs ./scripts/lib/bind-host.mjs
COPY --from=builder --chown=nextjs:nodejs /app/scripts/lib/bound-address.mjs ./scripts/lib/bound-address.mjs

USER nextjs

EXPOSE 3000
ENV PORT 3000
# Inside a container the server must listen on all interfaces so the published port reaches
# it. That is a deliberate non-loopback bind, so opt in explicitly; the launcher logs a warning.
# docker-compose.yml publishes the port on the host's 127.0.0.1 only unless you change it.
ENV OPENGRIMOIRE_HOST "0.0.0.0"
ENV OPENGRIMOIRE_ALLOW_NONLOOPBACK "1"

CMD ["node", "scripts/serve.mjs", "standalone"] 