import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, PlugZap } from "lucide-react";
import { api, type ConnectionsResponse, type LocalConnection, type ReadonlyConnectionProfile } from "@/lib/api";

const fieldClass = "w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus:border-primary";

/** Short broker name: drop the adapter jargon unless it is needed to tell two profiles apart. */
function brokerName(profile: ReadonlyConnectionProfile, profiles: ReadonlyConnectionProfile[]): string {
  const parts = profile.label.split(" · ");
  const base = parts[0];
  const shared = profiles.filter((item) => item.label.split(" · ")[0] === base).length > 1;
  if (shared && parts[1]) return `${base} · ${parts[1].replace(/ Read-Only$/, "")}`;
  return base;
}

interface Props {
  data: ConnectionsResponse | null;
  onConnected: (connection: LocalConnection, label: string) => void | Promise<void>;
}

/**
 * Connects a read-only broker account in one place: pick the broker, enter the
 * credentials it needs, then the new connection is added to the account list.
 * Nothing here can place an order.
 */
export function BrokerConnectForm({ data, onConnected }: Props) {
  const { t } = useTranslation();
  const [profileId, setProfileId] = useState("");
  const [label, setLabel] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const profiles = useMemo(
    () => (data?.profiles ?? []).filter((profile) => !profile.invalid_plugin && profile.portfolio_eligible !== false),
    [data],
  );
  const names = useMemo(
    () => new Map(profiles.map((profile) => [profile.id, brokerName(profile, profiles)])),
    [profiles],
  );
  const selected = profiles.find((profile) => profile.id === profileId);

  function choose(value: string) {
    setProfileId(value);
    setValues({});
    setError(null);
    setMessage(null);
    const profile = profiles.find((item) => item.id === value);
    setLabel(profile ? brokerName(profile, profiles) : "");
  }

  function nextId(profile: ReadonlyConnectionProfile): string {
    const ids = new Set(data?.connections.map((connection) => connection.id) ?? []);
    const base = `${profile.connector}-${profile.environment}`;
    if (!ids.has(base)) return base;
    let suffix = 2;
    while (ids.has(`${base}-${suffix}`)) suffix += 1;
    return `${base}-${suffix}`;
  }

  async function connect() {
    if (!selected || busy) return;
    if (selected.credential_fields.some((field) => field.required && !values[field.name]?.trim())) {
      setError(t("portfolio.editor.missingCredentials"));
      return;
    }
    const name = label.trim() || brokerName(selected, profiles);
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const created = await api.createConnection({ id: nextId(selected), profile_id: selected.id, label: name });
      const filled = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()));
      if (Object.keys(filled).length) {
        await api.saveConnectionCredentials(created.connection.id, filled);
      }
      await onConnected(created.connection, name);
      setProfileId("");
      setLabel("");
      setValues({});
      setMessage(t("portfolio.editor.connected", { label: name }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  const note = selected
    ? selected.credential_fields.length
      ? null
      : selected.transport === "remote_mcp"
        ? t("portfolio.connections.oauthNote")
        : t("portfolio.connections.localNote")
    : null;

  return <div className="mt-3 space-y-3">
    <label className="block text-xs text-muted-foreground">{t("portfolio.editor.profile")}
      <select
        value={profileId}
        onChange={(event) => choose(event.target.value)}
        disabled={!profiles.length || busy}
        className={`mt-1 ${fieldClass}`}
        aria-label={t("portfolio.editor.profile")}
      >
        <option value="">{t("portfolio.editor.chooseProfile")}</option>
        {profiles.map((profile) => <option key={profile.id} value={profile.id}>{names.get(profile.id)}</option>)}
      </select>
    </label>
    {selected ? <>
      {selected.onboarding?.setup_hint ? <p className="text-xs leading-5 text-muted-foreground">{selected.onboarding.setup_hint}</p> : null}
      {selected.onboarding?.install_command ? <code className="block overflow-x-auto rounded bg-muted px-2 py-1.5 text-xs">{selected.onboarding.install_command}</code> : null}
      <label className="block text-xs text-muted-foreground">{t("portfolio.connections.displayName")}
        <input value={label} onChange={(event) => setLabel(event.target.value)} className={`mt-1 ${fieldClass}`} aria-label={t("portfolio.connections.displayName")} />
      </label>
      {selected.credential_fields.length ? <div className="grid gap-2 sm:grid-cols-2">
        {selected.credential_fields.map((field) => <label key={field.name} className="text-xs text-muted-foreground">
          {field.label}{field.required ? <span className="ml-1 text-danger">*</span> : <span className="ml-1">{t("portfolio.connections.optional")}</span>}
          <input
            type={field.secret ? "password" : "text"}
            value={values[field.name] ?? ""}
            onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
            className={`mt-1 ${fieldClass}`}
            autoComplete="off"
            aria-label={field.label}
          />
        </label>)}
      </div> : note ? <p className="text-xs leading-5 text-muted-foreground">{note}</p> : null}
      <button
        type="button"
        onClick={() => void connect()}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <PlugZap className="h-4 w-4" />}
        {busy ? t("portfolio.editor.connecting") : t("portfolio.editor.connect")}
      </button>
    </> : null}
    {error ? <p role="alert" className="text-xs break-words text-danger">{error}</p> : null}
    {message ? <p role="status" className="text-xs text-positive">{message}</p> : null}
  </div>;
}
