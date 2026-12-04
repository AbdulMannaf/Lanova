import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, KeyRound, Globe, Laptop, Play, QrCode as QrIcon, RotateCw, Square, TriangleAlert } from 'lucide-react';
import { QrCode } from '../QrCode';
import { bridge, errorText, onEvent, type Address, type NetInterface, type ServerSettings, type ServerStatus } from '../bridge';
import { Badge, Button, Card, Dialog, Input, Toggle, cn } from '../ui';
import { useT } from '../i18n';

// Labels are desktop.server.state.<state>.
const stateTone: Record<ServerStatus['state'], 'success' | 'warning' | 'danger' | 'muted'> = {
  running: 'success',
  starting: 'warning',
  stopping: 'warning',
  stopped: 'muted',
  error: 'danger',
};

/** Built-in administrator created on first start (internal/auth/store.go). */
export const DEFAULT_USERNAME = 'root';
export const DEFAULT_PASSWORD = 'root';

export default function ServerPage() {
  const { t, i18n } = useT();
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [saved, setSaved] = useState<ServerSettings | null>(null);
  const [form, setForm] = useState<ServerSettings | null>(null);
  const [ifaces, setIfaces] = useState<NetInterface[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Shown while the built-in administrator still has the password it was created with.
  const [firstLogin, setFirstLogin] = useState(false);
  useEffect(() => {
    bridge.UsesDefaultPassword().then(setFirstLogin, () => setFirstLogin(false));
  }, []);

  const loadInterfaces = useCallback(() => bridge.Interfaces().then((l) => setIfaces((l ?? []).filter((i) => !i.loopback))), []);

  useEffect(() => {
    bridge.Status().then(setStatus).catch((e) => setError(errorText(e)));
    bridge.ServerSettings().then((s) => {
      setSaved(s);
      setForm(s);
    });
    loadInterfaces();
    return onEvent<ServerStatus>('server:status', (s) => {
      setStatus(s);
      loadInterfaces();
    });
  }, [loadInterfaces]);

  const run = async (label: string, fn: () => Promise<ServerStatus>) => {
    setBusy(label);
    setError(null);
    try {
      setStatus(await fn());
    } catch (e) {
      setError(errorText(e));
      bridge.Status().then(setStatus);
    } finally {
      setBusy(null);
    }
  };

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const running = status?.state === 'running';
  const restartNeeded =
    running && saved && status && (saved.port !== status.port || JSON.stringify(saved.bindAddresses ?? []) !== JSON.stringify(status.bind ?? []));

  const save = async () => {
    if (!form) return;
    setBusy('save');
    setError(null);
    try {
      const s = await bridge.SaveServerSettings({ ...form, port: Number(form.port) });
      setSaved(s);
      setForm(s);
      setNotice(t('desktop.serverSettings.saved'));
      setTimeout(() => setNotice(null), 2500);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!status || !form) return <p className="text-muted">{t('common.states.loading')}</p>;
  const local = (status.addresses ?? []).filter((a) => a.kind === 'localhost');
  const network = (status.addresses ?? []).filter((a) => a.kind === 'ipv4');
  const allInterfaces = !form.bindAddresses || form.bindAddresses.length === 0;

  return (
    <div className="grid gap-4">
      <Card
        title={t('desktop.server.title')}
        description={t('desktop.server.description')}
        actions={<Badge tone={stateTone[status.state]}>{t(`desktop.server.state.${status.state}`)}</Badge>}
      >
        <div className="flex flex-wrap items-center gap-2">
          {!running ? (
            <Button variant="primary" icon={<Play className="size-3.5" />} loading={busy === 'start'} disabled={!!busy || status.state === 'starting'} onClick={() => run('start', bridge.Start)}>
              {t('desktop.server.start')}
            </Button>
          ) : (
            <Button variant="danger" icon={<Square className="size-3.5" />} loading={busy === 'stop'} disabled={!!busy} onClick={() => run('stop', bridge.Stop)}>
              {t('desktop.server.stop')}
            </Button>
          )}
          <Button icon={<RotateCw className="size-3.5" />} loading={busy === 'restart'} disabled={!!busy || !running} onClick={() => run('restart', bridge.Restart)}>
            {t('desktop.server.restart')}
          </Button>
          {running && status.startedAt && <span className="ml-auto text-[12px] text-muted">{t('desktop.server.runningSince', { time: new Date(status.startedAt).toLocaleTimeString(i18n.meta.intl) })}</span>}
        </div>
        {status.error && <Alert>{status.error}</Alert>}
        {error && <Alert>{error}</Alert>}
        {restartNeeded && <Alert tone="warning">{t('desktop.server.restartNeeded')}</Alert>}
        {running && !status.webUI && <Alert tone="warning">{t('desktop.server.noWebUI')}</Alert>}
        {firstLogin && (
          <div className="mt-3 flex items-start gap-3 rounded-md border border-accent/40 bg-accent-soft px-3 py-2.5 text-[12.5px]">
            <KeyRound className="mt-0.5 size-4 shrink-0 text-accent" />
            <div className="min-w-0">
              <p className="font-semibold">{t('desktop.server.firstLogin.title')}</p>
              <p className="text-muted">
                {t('desktop.server.firstLogin.body', { username: DEFAULT_USERNAME, password: DEFAULT_PASSWORD })}
              </p>
            </div>
          </div>
        )}

        {running && (
          <div className="mt-4 grid gap-4">
            <AddressGroup icon={<Laptop className="size-3.5" />} title={t('desktop.server.localGroup')} addresses={local} />
            <AddressGroup
              icon={<Globe className="size-3.5" />}
              title={t('desktop.server.networkGroup')}
              addresses={network}
              empty={t('desktop.server.noNetwork')}
            />
          </div>
        )}
      </Card>

      <Card
        title={t('desktop.serverSettings.title')}
        actions={
          <div className="flex items-center gap-2">
            {notice && <span className="text-[12px] text-success">{notice}</span>}
            <Button variant="primary" disabled={!dirty || !!busy} loading={busy === 'save'} onClick={save}>
              {t('common.actions.save')}
            </Button>
          </div>
        }
      >
        <div className="grid gap-5">
          <label className="grid max-w-xs gap-1.5">
            <span className="text-[12.5px] font-medium">{t('desktop.serverSettings.port')}</span>
            <Input type="number" min={1} max={65535} value={form.port} onChange={(e) => setForm({ ...form, port: Number(e.target.value) })} />
            <span className="text-[12px] text-muted">{t('desktop.serverSettings.portHint')}</span>
          </label>

          <div className="grid gap-2">
            <span className="text-[12.5px] font-medium">{t('desktop.serverSettings.listenOn')}</span>
            <Toggle
              checked={allInterfaces}
              onChange={(v) => setForm({ ...form, bindAddresses: v ? [] : ifaces.map((i) => i.ip) })}
              label={t('desktop.serverSettings.allInterfaces')}
              hint={t('desktop.serverSettings.allInterfacesHint')}
            />
            {!allInterfaces && (
              <div className="ml-11 grid gap-1.5">
                {ifaces.length === 0 && <span className="text-[12px] text-muted">{t('desktop.serverSettings.noInterfaces')}</span>}
                {ifaces.map((i) => {
                  const on = form.bindAddresses?.includes(i.ip) ?? false;
                  return (
                    <label key={i.ip} className="flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        className="accent-[var(--c-accent)]"
                        checked={on}
                        onChange={() =>
                          setForm({ ...form, bindAddresses: on ? form.bindAddresses!.filter((x) => x !== i.ip) : [...(form.bindAddresses ?? []), i.ip] })
                        }
                      />
                      <span className="font-mono">{i.ip}</span>
                      <span className="text-muted">{i.name}</span>
                      {i.linkLocal && <Badge tone="muted">{t('desktop.serverSettings.linkLocal')}</Badge>}
                    </label>
                  );
                })}
                <span className="text-[12px] text-muted">{t('desktop.serverSettings.localhostAlways')}</span>
              </div>
            )}
          </div>

          <Toggle checked={form.autoOpenBrowser} onChange={(v) => setForm({ ...form, autoOpenBrowser: v })} label={t('desktop.serverSettings.autoOpen')} hint={t('desktop.serverSettings.autoOpenHint')} />
          <Toggle checked={form.autoStart} onChange={(v) => setForm({ ...form, autoStart: v })} label={t('desktop.serverSettings.autoStart')} hint={t('desktop.serverSettings.autoStartHint')} />
          <Toggle checked={form.startOnBoot} onChange={(v) => setForm({ ...form, startOnBoot: v })} label={t('desktop.serverSettings.startOnBoot')} hint={t('desktop.serverSettings.startOnBootHint')} />
        </div>
      </Card>
    </div>
  );
}

function AddressGroup({ icon, title, addresses, empty }: { icon: React.ReactNode; title: string; addresses: Address[]; empty?: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium tracking-wide text-muted uppercase">
        {icon}
        {title}
      </div>
      {addresses.length === 0 && empty && <p className="text-[12.5px] text-muted">{empty}</p>}
      <ul className="grid gap-1">
        {addresses.map((a) => (
          <AddressRow key={a.url} a={a} />
        ))}
      </ul>
    </div>
  );
}

function AddressRow({ a }: { a: Address }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  const [qr, setQr] = useState(false);
  const url = `${a.url}/`;
  const copy = async () => {
    await bridge.CopyText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <li className="group flex h-9 items-center gap-2 rounded-md border border-line bg-surface-2 px-3">
      <span className={cn('size-1.5 rounded-full', a.kind === 'ipv4' ? 'bg-accent' : 'bg-faint')} />
      <span className="font-mono text-[13px]">{url}</span>
      {a.interface && <span className="truncate text-[12px] text-muted">{a.interface}</span>}
      <span className="ml-auto flex items-center gap-1">
        <button type="button" onClick={copy} title={t('desktop.server.copyAddress')} className="inline-flex h-7 items-center gap-1 rounded px-2 text-[12px] text-muted hover:bg-hover hover:text-fg">
          {copied ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
          {copied ? t('common.actions.copied') : t('common.actions.copy')}
        </button>
        <button type="button" onClick={() => setQr(true)} title={t('desktop.server.showQr')} aria-label={t('desktop.server.showQr')} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg">
          <QrIcon className="size-3.5" />
        </button>
        <button type="button" onClick={() => bridge.OpenURL(url)} title={t('desktop.server.openInBrowser')} className="inline-flex size-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-fg">
          <ExternalLink className="size-3.5" />
        </button>
      </span>
      {qr && (
        <Dialog title={t('desktop.server.qrTitle')} onClose={() => setQr(false)} footer={<Button onClick={() => setQr(false)}>{t('common.actions.close')}</Button>}>
          <div className="flex flex-col items-center gap-3">
            <QrCode value={url} label={url} />
            <p className="font-mono text-[13px] break-all">{url}</p>
            <p className="text-center text-[12.5px] text-muted">{t('desktop.server.qrHint')}</p>
          </div>
        </Dialog>
      )}
    </li>
  );
}

function Alert({ children, tone = 'danger' }: { children: React.ReactNode; tone?: 'danger' | 'warning' }) {
  return (
    <div className={cn('mt-3 flex items-start gap-2 rounded-md px-3 py-2 text-[12.5px]', tone === 'danger' ? 'bg-danger-soft text-danger' : 'bg-warning/12 text-warning')}>
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
