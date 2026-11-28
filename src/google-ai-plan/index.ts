import { Plugin } from "@opencode/plugin"
import type { Credential } from "@opencode/schema/credential"
import type { Integration } from "@opencode/schema/integration"
import type { Model } from "@opencode/schema/model"
import type { Provider } from "@opencode/schema/provider"
import {
  GOOGLE_AI_PLAN_MODELS,
  INTEGRATION_ID,
  INTERACTIONS_PACKAGE,
  METHOD_ID,
  PROVIDER_ID,
  PROVIDER_NAME,
  rewriteInteractionsRequest,
} from "./models.ts"
import { type AuthorizationSession, refreshAccessToken, requireClient, startAuthorization } from "./oauth.ts"

const ZERO_COST: Model.Cost = {
  input: 0 as Model.Cost["input"],
  output: 0 as Model.Cost["output"],
  cache: {
    read: 0 as Model.Cost["cache"]["read"],
    write: 0 as Model.Cost["cache"]["write"],
  },
}

function buildModels(): Model.Info[] {
  return GOOGLE_AI_PLAN_MODELS.map((spec) => ({
    id: spec.id as Model.ID,
    modelID: spec.id as Model.ID,
    providerID: PROVIDER_ID as Provider.ID,
    family: spec.family as Model.Family,
    name: spec.name,
    capabilities: {
      tools: true,
      input: ["text", "image"],
      output: ["text"],
      temperature: true,
    },
    variants: spec.thinkingLevels.map((level) => ({
      id: level as Model.VariantID,
      settings: {
        thinkingLevel: level,
        thinkingSummaries: "auto",
      },
    })),
    time: { released: 0 },
    cost: [ZERO_COST],
    status: "active",
    enabled: true,
    limit: {
      context: 1_048_576,
      output: 65_536,
    },
  }))
}

export default Plugin.define({
  id: "google-ai-plan",
  async setup(ctx) {
    const activeSessions = new Set<AuthorizationSession>()
    const getClient = () => requireClient(ctx.options)

    await ctx.integration.transform((editor) => {
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: {
          id: METHOD_ID,
          type: "oauth",
          label: "Sign in with Google (AI Ultra)",
        },
        authorize: async () => {
          const client = getClient()
          const session = await startAuthorization(client)
          activeSessions.add(session)
          const callback = session.callback
            .then(
              (tokens): Credential.OAuth => ({
                type: "oauth",
                methodID: METHOD_ID as Integration.MethodID,
                access: tokens.access,
                refresh: tokens.refresh,
                expires: tokens.expires,
                metadata: { ...tokens.metadata },
              }),
            )
            .finally(() => {
              activeSessions.delete(session)
            })
          return {
            url: session.url,
            instructions:
              "Complete Google sign-in in your browser. If the browser is on another machine, paste the final redirect URL.",
            expiresAt: session.expiresAt,
            mode: "auto",
            callback,
            submit: session.submit,
          }
        },
        refresh: async (credential) => {
          const client = getClient()
          const tokens = await refreshAccessToken(client, {
            refresh: credential.refresh,
            metadata: credential.metadata,
          })
          return {
            type: "oauth",
            methodID: credential.methodID,
            access: tokens.access,
            refresh: tokens.refresh,
            expires: tokens.expires,
            metadata: { ...tokens.metadata },
          }
        },
        label: (credential) => {
          const email = credential.metadata?.email
          return typeof email === "string" && email ? email : PROVIDER_NAME
        },
      })
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = PROVIDER_NAME
      })
    })

    await ctx.provider.transform((editor) => {
      editor.add({
        info: {
          id: PROVIDER_ID as Provider.ID,
          integrationID: INTEGRATION_ID as Integration.ID,
          name: PROVIDER_NAME,
          activation: "auto",
          package: INTERACTIONS_PACKAGE,
        },
        models: buildModels(),
      })
    })

    await ctx.session.hook("http.request", async (event) => {
      if (event.model.providerID !== PROVIDER_ID) return
      event.request = await rewriteInteractionsRequest(event.request)
    })

    return () => {
      for (const session of activeSessions) session.close()
      activeSessions.clear()
    }
  },
})
