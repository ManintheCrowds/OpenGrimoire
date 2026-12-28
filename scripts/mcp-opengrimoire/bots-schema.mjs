/** MCP input schema; kept equivalent to docs/schemas/familiar-heartbeat.v1.json by tests. */
export const BOTS_HEARTBEAT_SCHEMA = {
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "schema_version": {
      "const": 1
    },
    "bot_id": {
      "type": "string",
      "pattern": "^[a-z0-9][a-z0-9-]{0,63}$",
      "not": {
        "const": "heartbeat"
      },
      "description": "Existing team agent_id; checked by scanTeamAgentId. The reserved ids heartbeat, digest and replay are rejected case-insensitively."
    },
    "name": {
      "type": "string",
      "minLength": 1,
      "maxLength": 80,
      "description": "One-line text checked by scanTeamText and additional PII checks. Secrets, contact details, network locations and paths are rejected."
    },
    "lane": {
      "type": "string",
      "enum": [
        "builder",
        "scout",
        "security",
        "creative",
        "ops",
        "pm",
        "necromancer",
        "research",
        "personal",
        "other"
      ]
    },
    "current_work": {
      "anyOf": [
        {
          "type": "string",
          "minLength": 1,
          "maxLength": 80,
          "description": "One-line text checked by scanTeamText and additional PII checks. Secrets, contact details, network locations and paths are rejected."
        },
        {
          "type": "null"
        }
      ]
    },
    "active_routines_count": {
      "anyOf": [
        {
          "type": "integer",
          "minimum": 0,
          "maximum": 999
        },
        {
          "type": "null"
        }
      ]
    },
    "open_prs": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "repo": {
            "type": "string",
            "pattern": "^[A-Za-z0-9._-]{1,100}$",
            "description": "Repository under ManintheCrowds. Dot-only path segments are rejected."
          },
          "number": {
            "type": "integer",
            "minimum": 1,
            "maximum": 1000000
          },
          "draft": {
            "type": "boolean"
          },
          "ci_state": {
            "type": "string",
            "enum": [
              "success",
              "failure",
              "pending",
              "error",
              "none",
              "unknown"
            ]
          }
        },
        "required": [
          "repo",
          "number",
          "draft",
          "ci_state"
        ]
      },
      "maxItems": 20
    },
    "pending_approvals": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^[A-Za-z0-9._:-]{1,64}$"
          },
          "kind": {
            "type": "string",
            "enum": [
              "pr_merge",
              "pr_close",
              "clarification",
              "noca_gate",
              "routine_budget",
              "other"
            ]
          },
          "summary": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80,
            "description": "One-line text checked by scanTeamText and additional PII checks. Secrets, contact details, network locations and paths are rejected."
          },
          "target": {
            "oneOf": [
              {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "type": {
                    "const": "github_pr"
                  },
                  "repo": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]{1,100}$",
                    "description": "Repository under ManintheCrowds. Dot-only path segments are rejected."
                  },
                  "number": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000000
                  }
                },
                "required": [
                  "type",
                  "repo",
                  "number"
                ]
              },
              {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "type": {
                    "const": "clarification"
                  },
                  "id": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9-]{1,64}$"
                  }
                },
                "required": [
                  "type",
                  "id"
                ]
              },
              {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "type": {
                    "const": "none"
                  }
                },
                "required": [
                  "type"
                ]
              }
            ]
          },
          "created_at": {
            "type": "string",
            "format": "date-time",
            "maxLength": 40,
            "description": "ISO 8601 timestamp with Z or an explicit UTC offset."
          }
        },
        "required": [
          "id",
          "kind",
          "summary",
          "target",
          "created_at"
        ]
      },
      "maxItems": 20,
      "description": "Display-only advisory approvals. No action URLs or callbacks."
    },
    "recent_trophies": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "label": {
            "type": "string",
            "minLength": 1,
            "maxLength": 80,
            "description": "One-line text checked by scanTeamText and additional PII checks. Secrets, contact details, network locations and paths are rejected."
          },
          "ref": {
            "oneOf": [
              {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "type": {
                    "const": "github_pr"
                  },
                  "repo": {
                    "type": "string",
                    "pattern": "^[A-Za-z0-9._-]{1,100}$",
                    "description": "Repository under ManintheCrowds. Dot-only path segments are rejected."
                  },
                  "number": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1000000
                  }
                },
                "required": [
                  "type",
                  "repo",
                  "number"
                ]
              },
              {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                  "type": {
                    "const": "none"
                  }
                },
                "required": [
                  "type"
                ]
              }
            ]
          },
          "completed_at": {
            "type": "string",
            "format": "date-time",
            "maxLength": 40,
            "description": "ISO 8601 timestamp with Z or an explicit UTC offset."
          }
        },
        "required": [
          "label",
          "ref",
          "completed_at"
        ]
      },
      "maxItems": 5
    },
    "skills": {
      "type": "array",
      "items": {
        "type": "string",
        "pattern": "^[a-z0-9][a-z0-9-]{0,63}$"
      },
      "maxItems": 30
    },
    "handoff_targets": {
      "type": "array",
      "items": {
        "type": "string",
        "pattern": "^[a-z0-9][a-z0-9-]{0,63}$",
        "not": {
          "const": "heartbeat"
        },
        "description": "Existing team agent_id; checked by scanTeamAgentId. The reserved ids heartbeat, digest and replay are rejected case-insensitively."
      },
      "maxItems": 20
    },
    "usage_hint": {
      "anyOf": [
        {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "tier": {
              "type": "string",
              "enum": [
                "low",
                "medium",
                "high"
              ]
            },
            "runs_24h": {
              "type": "integer",
              "minimum": 0,
              "maximum": 100000
            }
          }
        },
        {
          "type": "null"
        }
      ]
    },
    "sprite_ref": {
      "anyOf": [
        {
          "oneOf": [
            {
              "type": "string",
              "pattern": "^/sprites/[a-z0-9][a-z0-9/_-]{0,80}/$"
            },
            {
              "type": "string",
              "pattern": "^sigil:[a-z0-9][a-z0-9-]{0,63}$"
            }
          ]
        },
        {
          "type": "null"
        }
      ],
      "description": "Local sprite directory or sigil only. No traversal, empty path segments, remote URLs, query strings or fragments."
    },
    "provenance": {
      "type": "string",
      "enum": [
        "live",
        "synthetic"
      ],
      "default": "live"
    },
    "visibility": {
      "type": "string",
      "enum": [
        "private",
        "public"
      ],
      "default": "private",
      "description": "Defaults to private. The personal lane must remain private."
    },
    "last_seen_at": {
      "anyOf": [
        {
          "type": "string",
          "format": "date-time",
          "maxLength": 40,
          "description": "ISO 8601 timestamp with Z or an explicit UTC offset."
        },
        {
          "type": "null"
        }
      ]
    },
    "heartbeat_id": {
      "type": "string",
      "pattern": "^[A-Za-z0-9-]{8,64}$",
      "description": "Idempotency key scoped to bot_id."
    }
  },
  "required": [
    "bot_id",
    "name",
    "lane"
  ]
};
