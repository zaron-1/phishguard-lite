import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";

const Body = z.object({
  email: z.string().trim().email(),
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Local-development-only sign-in.
 *
 * Mints a Supabase magic-link token on the server and hands it to the browser,
 * which verifies it with `verifyOtp`. This avoids email delivery entirely.
 * It is blocked on any host other than localhost/127.0.0.1.
 */
export const Route = createFileRoute("/api/dev-login")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const host = request.headers.get("host") ?? "";
        if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host)) {
          return new Response("Forbidden", { status: 403 });
        }

        let payload: unknown;
        try {
          payload = await request.json();
        } catch {
          return new Response("Invalid JSON", { status: 400 });
        }

        const parsed = Body.safeParse(payload);
        if (!parsed.success) {
          return new Response("A valid email is required", { status: 400 });
        }

        const email = parsed.data.email;
        const origin = new URL(request.url).origin;

        try {
          const { supabaseAdmin } = await import(
            "@/integrations/supabase/client.server"
          );
          const options = { redirectTo: `${origin}/auth/callback` };

          let result = await supabaseAdmin.auth.admin.generateLink({
            type: "magiclink",
            email,
            options,
          });
          let props = result.data?.properties;

          if (!props) {
            // First-time email: create the user, then mint the token.
            const created = await supabaseAdmin.auth.admin.createUser({
              email,
              email_confirm: true,
            });
            if (
              created.error &&
              !created.error.message.toLowerCase().includes("already")
            ) {
              throw created.error;
            }
            result = await supabaseAdmin.auth.admin.generateLink({
              type: "magiclink",
              email,
              options,
            });
            props = result.data?.properties;
          }

          if (!props) {
            throw result.error ?? new Error("Could not generate a sign-in token");
          }

          return json({
            token_hash: props.hashed_token,
            type: props.verification_type,
          });
        } catch (error) {
          console.error("[dev-login] failed:", error);
          return json(
            {
              error:
                error instanceof Error
                  ? error.message
                  : "Local sign-in failed",
            },
            500,
          );
        }
      },
    },
  },
});
