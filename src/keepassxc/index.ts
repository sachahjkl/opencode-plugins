import { Plugin } from "@opencode/plugin"
import { save } from "./store.ts"

export default Plugin.define({
  id: "keepassxc",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "keepassxc_store",
        description:
          "Only on explicit request, create a project secret. Supply a public label only. Enter or generate the value in the local dialog, never in chat.",
        options: { codemode: false },
        input: {
          type: "object",
          properties: { name: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_.-]{0,63}$" } },
          required: ["name"],
          additionalProperties: false,
        },
        async execute(input, { sessionID, signal }) {
          const status = await save(
            input,
            async () => (await ctx.session.get({ sessionID })).location.directory,
            signal,
          )
          return { content: JSON.stringify({ status }) }
        },
      })
    })
  },
})
