import { Rpc } from "@opencode/plugin/rpc"

export const Mail = Rpc.define({
  id: "session-mail",
  events: {},
  methods: {
    inbox: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, before: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          messages: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                title: { type: "string" },
                body: { type: "string" },
              },
              required: ["id", "title", "body"],
              additionalProperties: false,
            },
          },
        },
        required: ["messages"],
        additionalProperties: false,
      },
    },
  },
})
