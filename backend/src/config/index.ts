import { z } from "zod";
import {
  Providers,
  chatCompletion,
  forecast,
  wechat,
} from "../adapters/providers";
import { digest } from "../adapters/db";
import { localPreview } from "../adapters/localPreview";
const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((v) => v === "true");
export function config(input: NodeJS.ProcessEnv) {
  const env = z
    .object({
      DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//),
      TOKEN_KEY: z.string().trim().min(32),
      PORT: z.coerce.number().int().positive().max(65535).default(3000),
      LOCAL_LOGIN: flag,
      DEMO_GUEST: flag,
      DEMO_RULES: flag,
      ALLOW_EXTERNAL: flag,
      ALLOW_PAID: flag,
      FREE_WEATHER: flag,
      SESSION_HOURS: z.coerce.number().int().min(1).max(8760).default(168),
      INVITE_HOURS: z.coerce.number().int().min(1).max(8760).default(24),
      INVITE_MAX_USES: z.coerce.number().int().min(1).max(1000).optional(),
      WECHAT_APP_ID: z.string().trim().optional(),
      WECHAT_SECRET: z.string().trim().optional(),
      MODEL_ENDPOINT: z.url({ protocol: /^https$/ }).optional(),
      MODEL_API_KEY: z.string().trim().optional(),
      BUDGET_BATCH: z.string().trim().optional(),
      BUDGET_MAX_CALLS: z.coerce
        .number()
        .int()
        .nonnegative()
        .max(100000)
        .default(0),
      MODEL_TIMEOUT_MS: z.coerce
        .number()
        .int()
        .min(1000)
        .max(90000)
        .default(30000),
    })
    .parse(input);
  if (
    env.LOCAL_LOGIN &&
    (input.NODE_ENV !== "development" || env.ALLOW_EXTERNAL)
  )
    throw Error("Local login requires offline development");
  const login = env.LOCAL_LOGIN
    ? async (subject: string) => ({ appId: "local", subject })
    : env.ALLOW_EXTERNAL && env.WECHAT_APP_ID && env.WECHAT_SECRET
      ? wechat(env.WECHAT_APP_ID, env.WECHAT_SECRET)
      : undefined;
  const providers: Providers = { timeoutMs: env.MODEL_TIMEOUT_MS };
  if (env.DEMO_RULES) {
    if (
      input.NODE_ENV !== "development" ||
      env.ALLOW_EXTERNAL ||
      env.ALLOW_PAID
    )
      throw Error("Local preview rules require offline development");
    providers.complete = localPreview;
  }
  if (env.ALLOW_EXTERNAL && env.FREE_WEATHER) providers.weather = forecast;
  if (
    env.ALLOW_EXTERNAL &&
    env.ALLOW_PAID &&
    env.MODEL_ENDPOINT &&
    env.MODEL_API_KEY &&
    env.BUDGET_BATCH?.trim() &&
    env.BUDGET_MAX_CALLS > 0
  ) {
    providers.complete = chatCompletion(env.MODEL_ENDPOINT, env.MODEL_API_KEY);
    providers.budget = { batch: env.BUDGET_BATCH, limit: env.BUDGET_MAX_CALLS };
  }
  providers.configId = digest(
    JSON.stringify([
      env.MODEL_ENDPOINT,
      !!providers.complete,
      providers.budget,
      !!providers.weather,
      providers.timeoutMs,
    ]),
  );
  return {
    url: env.DATABASE_URL,
    key: env.TOKEN_KEY,
    port: env.PORT,
    login,
    providers,
    settings: {
      demoGuest:
        input.DEMO_GUEST === undefined
          ? input.NODE_ENV === "development" && !env.ALLOW_EXTERNAL
          : env.DEMO_GUEST,
      sessionHours: env.SESSION_HOURS,
      inviteHours: env.INVITE_HOURS,
      inviteUses: env.INVITE_MAX_USES,
    },
  };
}
