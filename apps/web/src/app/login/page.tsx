import { fetchPublicApi } from "@/lib/server-api";
import { LoginForm, type SocialProviders } from "./login-form";

export default async function LoginPage() {
  const [providers, bootstrap] = await Promise.all([
    fetchPublicApi<SocialProviders>("/api/v1/auth/providers"),
    fetchPublicApi<{ bootstrapRequired: boolean }>("/api/v1/auth/bootstrap/status"),
  ]);
  return (
    <LoginForm
      initialBootstrapRequired={bootstrap?.bootstrapRequired}
      initialProviders={providers}
    />
  );
}
