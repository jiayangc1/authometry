import { fetchPublicApi } from "@/lib/server-api";
import { PortalLoginForm, type PortalSocialProviders } from "./portal-login-form";

export const dynamic = "force-dynamic";

export default async function PortalLoginPage() {
  const providers = await fetchPublicApi<PortalSocialProviders>("/api/v1/portal/auth/providers");
  return <PortalLoginForm initialProviders={providers} />;
}
