import { Plugin } from "@opencode/plugin/tui"
import { Mail } from "../session-mail/rpc.ts"

interface Message {
  id: string
  title: string
  body: string
}

export default Plugin.define({
  id: "mail-tui",
  setup(ctx) {
    ctx.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "mail.inbox",
          title: "Read session mail",
          palette: true,
          slash: { name: "mail" },
          run: async () => {
            const route = ctx.ui.router.current()
            if (route.type !== "session") {
              ctx.ui.toast.show({ message: "Open a session to read its mail." })
              return
            }
            try {
              const pages: (string | undefined)[] = [undefined]
              while (true) {
                const before = pages.at(-1)
                const { messages } = (await ctx.client
                  .rpc(Mail)
                  .inbox({ sessionID: route.sessionID, ...(before ? { before } : {}) })) as { messages: Message[] }
                if (!messages.length && !before) {
                  ctx.ui.toast.show({ message: "No mail for this session." })
                  return
                }
                const options = messages.map((m) => ({
                  title: m.body.split("\n")[0]?.slice(0, 90) || m.id,
                  description: m.title,
                  value: m.id,
                }))
                if (before) options.unshift({ title: "Newer messages", description: "", value: "newer" })
                if (messages.length === 50) options.push({ title: "Older messages", description: "", value: "older" })
                const selected = await ctx.ui.dialog.select({ title: "Session mail", options })
                if (!selected) return
                if (selected === "older") pages.push(messages.at(-1)?.id)
                else if (selected === "newer") pages.pop()
                else {
                  const row = messages.find((m) => m.id === selected)
                  if (row) await ctx.ui.dialog.alert({ title: row.title, message: row.body })
                }
              }
            } catch (error) {
              ctx.ui.toast.show({ message: `Cannot read session mail: ${error}`, variant: "error" })
            }
          },
        },
      ],
    }))
  },
})
