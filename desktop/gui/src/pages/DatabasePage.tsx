import { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, CircleCheck, Database, DatabaseBackup, PlugZap } from 'lucide-react';
import { bridge, errorText, onEvent, type DBDriver, type DBTarget, type DatabaseInfo, type MigrateProgress, type MigrateResult } from '../bridge';
import { Alert, Badge, Button, Card, Checkbox, Confirm, Field, Input, cn } from '../ui';
import { useT } from '../i18n';

type Step = 'driver' | 'connection' | 'confirm' | 'progress' | 'result';
const steps: Step[] = ['driver', 'connection', 'confirm', 'progress', 'result'];

export default function DatabasePage() {
  const { t } = useT();
  const [info, setInfo] = useState<DatabaseInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [wizard, setWizard] = useState(false);

  const load = useCallback(() => {
    bridge
      .DatabaseInfo()
      .then(setInfo)
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  const backup = async () => {
    setBusy('backup');
    setError(null);
    setNotice(null);
    try {
      const p = await bridge.BackupDatabase();
      if (p) setNotice(t('desktop.database.backupDone', { path: p }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };
  const restore = async () => {
    setConfirmRestore(false);
    setBusy('restore');
    setError(null);
    setNotice(null);
    try {
      const p = await bridge.RestoreDatabase();
      if (p) setNotice(t('desktop.database.restoreDone', { path: p }));
      load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!info && !error) return <p className="text-muted">{t('common.states.loading')}</p>;
  const drivers = info?.drivers ?? [];
  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? id;

  return (
    <div className="grid gap-4">
      <Card title={t('desktop.database.current')} description={t('desktop.database.currentDescription')}>
        {error && <Alert className="mb-3">{error}</Alert>}
        {notice && (
          <Alert tone="success" className="mb-3">
            <span className="break-all">{notice}</span>
          </Alert>
        )}
        {info && (
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-[13px]">
            <dt className="text-muted">{t('desktop.database.driver')}</dt>
            <dd>{driverName(info.driver)}</dd>
            <dt className="text-muted">{t('desktop.database.location')}</dt>
            <dd className="font-mono text-[12.5px] break-all">{info.location}</dd>
            <dt className="text-muted">{t('desktop.database.schema')}</dt>
            <dd className="flex items-center gap-2">
              {t('desktop.database.schemaValue', { version: info.schemaVersion, latest: info.latestVersion })}
              <Badge tone={info.schemaVersion >= info.latestVersion ? 'success' : 'warning'}>
                {info.schemaVersion >= info.latestVersion ? t('desktop.database.upToDate') : t('desktop.database.outdated')}
              </Badge>
            </dd>
          </dl>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button icon={<DatabaseBackup className="size-3.5" />} loading={busy === 'backup'} disabled={!!busy} onClick={backup}>
            {t('desktop.database.backup')}
          </Button>
          <Button icon={<ArchiveRestore className="size-3.5" />} loading={busy === 'restore'} disabled={!!busy} onClick={() => setConfirmRestore(true)}>
            {t('desktop.database.restore')}
          </Button>
        </div>
      </Card>

      {info &&
        (wizard ? (
          <SwitchWizard info={info} onClose={() => setWizard(false)} />
        ) : (
          <Card
            title={t('desktop.database.switch.title')}
            description={t('desktop.database.switch.description')}
            actions={
              <Button variant="primary" icon={<Database className="size-3.5" />} onClick={() => setWizard(true)}>
                {t('desktop.database.switch.start')}
              </Button>
            }
          >
            <p className="text-[12.5px] text-muted">{t('desktop.database.switch.intro')}</p>
          </Card>
        ))}

      {confirmRestore && (
        <Confirm
          title={t('desktop.database.restoreConfirm.title')}
          message={t('desktop.database.restoreConfirm.body')}
          confirmLabel={t('desktop.database.restore')}
          cancelLabel={t('common.actions.cancel')}
          onConfirm={restore}
          onClose={() => setConfirmRestore(false)}
        />
      )}
    </div>
  );
}

function SwitchWizard({ info, onClose }: { info: DatabaseInfo; onClose: () => void }) {
  const { t, i18n } = useT();
  const drivers = info.drivers ?? [];
  const [step, setStep] = useState<Step>('driver');
  const [target, setTarget] = useState<DBTarget>(() => ({ ...info.target, driver: info.target.driver || drivers[0]?.id || '' }));
  const [tested, setTested] = useState(false);
  const [testing, setTesting] = useState(false);
  const [clear, setClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<MigrateProgress | null>(null);
  const [result, setResult] = useState<MigrateResult | null>(null);
  const driver: DBDriver | undefined = drivers.find((d) => d.id === target.driver);

  useEffect(() => onEvent<MigrateProgress>('db:migrate', setProgress), []);

  const update = (patch: Partial<DBTarget>) => {
    setTarget((tg) => ({ ...tg, ...patch }));
    setTested(false);
  };
  const chooseDriver = (d: DBDriver) => update({ driver: d.id, port: d.defaultPort || 0 });

  const test = async () => {
    setTesting(true);
    setError(null);
    try {
      await bridge.TestDatabase({ ...target, port: Number(target.port) });
      setTested(true);
    } catch (e) {
      setError(errorText(e));
      setTested(false);
    } finally {
      setTesting(false);
    }
  };

  const migrate = async () => {
    setStep('progress');
    setError(null);
    setProgress(null);
    try {
      setResult(await bridge.MigrateDatabase({ ...target, port: Number(target.port) }, clear));
      setStep('result');
    } catch (e) {
      setError(errorText(e));
      setStep('confirm');
    }
  };

  const connectionValid = driver ? (driver.needsServer ? !!target.host.trim() && !!target.database.trim() && Number(target.port) > 0 : !!target.path.trim()) : false;
  const idx = steps.indexOf(step);

  return (
    <Card title={t('desktop.database.switch.title')} description={t(`desktop.database.switch.steps.${step}`)}>
      {/* @container: column layouts below depend on this card's width, not the window's
          (the panel beside the sidebar is far narrower than the window). */}
      <div className="@container min-w-0">
      <ol className="mb-4 flex flex-wrap gap-1.5">
        {steps.map((s, i) => (
          <li key={s} className={cn('rounded-full px-2.5 py-0.5 text-[11.5px] font-medium', i === idx ? 'bg-accent-soft text-accent' : i < idx ? 'bg-success/12 text-success' : 'bg-surface-2 text-muted')}>
            {i + 1}. {t(`desktop.database.switch.stepNames.${s}`)}
          </li>
        ))}
      </ol>
      {error && <Alert className="mb-3">{error}</Alert>}

      {step === 'driver' && (
        <div role="radiogroup" className="grid gap-1.5 @md:grid-cols-2">
          {drivers.map((d) => (
            <button
              key={d.id}
              type="button"
              role="radio"
              aria-checked={target.driver === d.id}
              onClick={() => chooseDriver(d)}
              className={cn('min-w-0 rounded-md border px-3 py-2 text-left break-words', target.driver === d.id ? 'border-accent bg-accent-soft' : 'border-line bg-surface-2 hover:bg-hover')}
            >
              <span className="block text-[13px] font-medium">{d.name}</span>
              <span className="block text-[12px] text-muted">{d.needsServer ? t('desktop.database.switch.serverDriver', { port: d.defaultPort }) : t('desktop.database.switch.fileDriver')}</span>
            </button>
          ))}
          {drivers.length === 0 && <p className="text-[12.5px] text-muted">{t('desktop.database.switch.noDrivers')}</p>}
        </div>
      )}

      {step === 'connection' && driver && (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (connectionValid) test();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
          }}
        >
          {driver.needsServer ? (
            <div className="grid gap-3">
              <div className="grid gap-3 @sm:grid-cols-[minmax(0,1fr)_7rem]">
              <Field label={t('desktop.database.fields.host')}>
                <Input autoFocus value={target.host} placeholder="localhost" onChange={(e) => update({ host: e.target.value })} />
              </Field>
              <Field label={t('desktop.database.fields.port')}>
                <Input type="number" min={1} max={65535} value={target.port || ''} placeholder={String(driver.defaultPort)} onChange={(e) => update({ port: Number(e.target.value) })} />
              </Field>
              </div>
              <Field label={t('desktop.database.fields.database')}>
                <Input value={target.database} onChange={(e) => update({ database: e.target.value })} />
              </Field>
              <div className="grid gap-3 @sm:grid-cols-2">
              <Field label={t('desktop.database.fields.user')}>
                <Input value={target.user} autoComplete="off" onChange={(e) => update({ user: e.target.value })} />
              </Field>
              <Field label={t('desktop.database.fields.password')}>
                <Input type="password" value={target.password} autoComplete="new-password" onChange={(e) => update({ password: e.target.value })} />
              </Field>
              </div>
              <Field label={t('desktop.database.fields.params')} hint={t('desktop.database.fields.paramsHint')}>
                <Input value={target.params} onChange={(e) => update({ params: e.target.value })} />
              </Field>
            </div>
          ) : (
            <Field label={t('desktop.database.fields.path')} hint={t('desktop.database.fields.pathHint')}>
              <Input autoFocus value={target.path} onChange={(e) => update({ path: e.target.value })} />
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" icon={<PlugZap className="size-3.5" />} loading={testing} disabled={!connectionValid}>
              {t('desktop.database.switch.test')}
            </Button>
            {tested && (
              <span className="flex items-center gap-1 text-[12.5px] text-success">
                <CircleCheck className="size-3.5" />
                {t('desktop.database.switch.testOk')}
              </span>
            )}
          </div>
        </form>
      )}

      {step === 'confirm' && driver && (
        <div className="grid gap-3 text-[13px]">
          <p>{t('desktop.database.switch.confirmBody', { driver: driver.name })}</p>
          <p className="text-muted">{t('desktop.database.switch.confirmSafe')}</p>
          <Checkbox checked={clear} onChange={setClear} label={t('desktop.database.switch.clearTarget')} hint={t('desktop.database.switch.clearTargetHint')} />
        </div>
      )}

      {step === 'progress' && (
        <div className="grid gap-2">
          <div className="h-2 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full bg-accent transition-all" style={{ width: `${progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%` }} />
          </div>
          <p className="text-[12.5px] text-muted">
            {progress ? t('desktop.database.switch.progress', { table: progress.table, done: progress.done, total: progress.total }) : t('desktop.database.switch.preparing')}
          </p>
        </div>
      )}

      {step === 'result' && result && (
        <div className="grid gap-3">
          <Alert tone="success">{t('desktop.database.switch.done', { seconds: new Intl.NumberFormat(i18n.meta.intl, { maximumFractionDigits: 1 }).format(result.durationMs / 1000) })}</Alert>
          {result.restartRequired && <Alert tone="warning">{t('desktop.database.switch.restartRequired')}</Alert>}
          <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="border-b border-line text-left text-muted">
                <th className="py-1 font-medium">{t('desktop.database.switch.table')}</th>
                <th className="py-1 text-right font-medium">{t('desktop.database.switch.rows')}</th>
              </tr>
            </thead>
            <tbody>
              {(result.tables ?? []).map((r) => (
                <tr key={r.name} className="border-b border-line/60">
                  <td className="py-1 font-mono break-all">{r.name}</td>
                  <td className="py-1 text-right tabular-nums">{r.rows.toLocaleString(i18n.meta.intl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
        {step !== 'progress' && step !== 'result' && <Button onClick={onClose}>{t('common.actions.cancel')}</Button>}
        {(step === 'connection' || step === 'confirm') && <Button onClick={() => setStep(steps[idx - 1])}>{t('common.actions.back')}</Button>}
        {step === 'driver' && (
          <Button variant="primary" disabled={!driver} onClick={() => setStep('connection')}>
            {t('common.actions.next')}
          </Button>
        )}
        {step === 'connection' && (
          <Button variant="primary" disabled={!tested} onClick={() => setStep('confirm')}>
            {t('common.actions.next')}
          </Button>
        )}
        {step === 'confirm' && (
          <Button variant="primary" onClick={migrate}>
            {t('desktop.database.switch.copy')}
          </Button>
        )}
        {step === 'result' && (
          <Button variant="primary" onClick={onClose}>
            {t('common.actions.close')}
          </Button>
        )}
      </div>
      </div>
    </Card>
  );
}
