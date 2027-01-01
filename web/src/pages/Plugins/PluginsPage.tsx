import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import { Button } from '../../components/Button/Button';
import { Icon } from '../../components/Icon/Icon';
import { PageHeader } from '../../components/PageHeader/PageHeader';
import { Spinner } from '../../components/Spinner/Spinner';
import { Switch } from '../../components/Switch/Switch';
import type { PluginInfo, PluginTestResult } from '../../types/plugin';
import './PluginsPage.scss';

interface RowState {
  pending: boolean;
  testing: boolean;
  error?: string;
  test?: PluginTestResult;
}

const EMPTY_ROW: RowState = { pending: false, testing: false };

export function PluginsPage() {
  const [plugins, setPlugins] = useState<PluginInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rows, setRows] = useState<Record<string, RowState>>({});

  const patchRow = useCallback((id: string, patch: Partial<RowState>): void => {
    setRows((current) => ({ ...current, [id]: { ...EMPTY_ROW, ...current[id], ...patch } }));
  }, []);

  const load = useCallback(async (): Promise<void> => {
    try {
      setPlugins(await api.listPlugins());
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'could not load plugins');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (plugin: PluginInfo, enabled: boolean): Promise<void> => {
    const previous = plugins;
    patchRow(plugin.id, { error: undefined });
    setPlugins((current) => current?.map((item) => (item.id === plugin.id ? { ...item, enabled } : item)) ?? null);
    patchRow(plugin.id, { pending: true });
    try {
      setPlugins(await api.setPluginEnabled(plugin.id, enabled));
    } catch (error) {
      setPlugins(previous);
      patchRow(plugin.id, { error: error instanceof Error ? error.message : 'could not change the plugin state' });
    } finally {
      patchRow(plugin.id, { pending: false });
    }
  };

  const test = async (plugin: PluginInfo): Promise<void> => {
    patchRow(plugin.id, { testing: true, error: undefined, test: undefined });
    try {
      const result = await api.testPlugin(plugin.id);
      patchRow(plugin.id, { test: result });
    } catch (error) {
      patchRow(plugin.id, { test: { ok: false, error: error instanceof Error ? error.message : 'the test failed' } });
    } finally {
      patchRow(plugin.id, { testing: false });
    }
  };

  return (
    <div className="lo-plugins">
      <PageHeader title="Plugins" />
      <div className="lo-plugins__body">
        <p className="lo-plugins__intro">
          Plugins give the model extra abilities it can call while answering. Your choices apply only to your own account, and a plugin
          only affects new messages - turning one off removes its tools from the model immediately.
        </p>

        {loadError !== null && (
          <div className="lo-plugins__error" role="alert">
            <Icon name="alert" size={16} />
            <span>{loadError}</span>
            <Button variant="ghost" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        )}

        {plugins === null && loadError === null && (
          <div className="lo-plugins__loading" role="status">
            <Spinner />
            <span>Loading plugins…</span>
          </div>
        )}

        {plugins !== null && plugins.length === 0 && (
          <div className="lo-plugins__empty">
            <Icon name="plug" size={28} />
            <h2 className="lo-plugins__empty-title">No plugins installed</h2>
            <p className="lo-plugins__empty-message">
              Plugins are small sub-tools that let the orchestrator reach outside the machine, such as searching the web.
            </p>
          </div>
        )}

        {plugins?.map((plugin) => (
          <PluginCard
            key={plugin.id}
            plugin={plugin}
            state={rows[plugin.id] ?? EMPTY_ROW}
            onToggle={(enabled) => void toggle(plugin, enabled)}
            onTest={() => void test(plugin)}
          />
        ))}
      </div>
    </div>
  );
}

interface PluginCardProps {
  plugin: PluginInfo;
  state: RowState;
  onToggle: (enabled: boolean) => void;
  onTest: () => void;
}

function PluginCard({ plugin, state, onToggle, onTest }: PluginCardProps) {
  const [testOpen, setTestOpen] = useState(false);
  const needsKeyNote = !plugin.keyConfigured && plugin.setupHint !== undefined;

  return (
    <section className={`lo-plugin${plugin.enabled ? ' lo-plugin--enabled' : ''}`} aria-labelledby={`plugin-${plugin.id}-title`}>
      <div className="lo-plugin__head">
        <div className="lo-plugin__identity">
          <span className="lo-plugin__icon" aria-hidden="true">
            <Icon name="plug" size={18} />
          </span>
          <div>
            <h2 className="lo-plugin__title" id={`plugin-${plugin.id}-title`}>
              {plugin.name}
            </h2>
            <p className="lo-plugin__version">v{plugin.version}</p>
          </div>
        </div>
        <Switch
          checked={plugin.enabled}
          onChange={onToggle}
          busy={state.pending}
          label={`${plugin.enabled ? 'Disable' : 'Enable'} ${plugin.name}`}
        />
      </div>

      <p className="lo-plugin__description">{plugin.description}</p>

      {plugin.tools.length > 0 && (
        <ul className="lo-plugin__tools" aria-label={`${plugin.name} tools`}>
          {plugin.tools.map((tool) => (
            <li key={tool} className="lo-plugin__tool">
              <code>{tool}</code>
            </li>
          ))}
        </ul>
      )}

      {needsKeyNote && (
        <p className="lo-plugin__note">
          <Icon name="alert" size={14} />
          <span>{plugin.setupHint}</span>
        </p>
      )}

      <div className="lo-plugin__actions">
        <Button variant="ghost" onClick={onTest} disabled={state.testing}>
          {state.testing ? (
            <>
              <Spinner />
              Testing…
            </>
          ) : (
            'Test search'
          )}
        </Button>
        <button type="button" className="lo-plugin__test-toggle" onClick={() => setTestOpen((open) => !open)} aria-expanded={testOpen}>
          {testOpen ? 'Hide result' : 'Show result'}
        </button>
      </div>

      <p className="lo-plugins__sr-status" role="status" aria-live="polite">
        {state.pending ? `Saving ${plugin.name} state…` : plugin.enabled ? `${plugin.name} is enabled` : `${plugin.name} is disabled`}
      </p>

      {state.error !== undefined && (
        <p className="lo-plugin__error" role="alert">
          <Icon name="alert" size={14} />
          {state.error}
        </p>
      )}

      {testOpen && state.test !== undefined && (
        <div className={`lo-plugin__result${state.test.ok ? ' lo-plugin__result--ok' : ' lo-plugin__result--err'}`}>
          {state.test.ok ? (
            <>
              <p className="lo-plugin__result-summary">
                <Icon name="check" size={14} />
                Search succeeded{state.test.summary !== undefined && state.test.summary.length > 0 ? ` · ${state.test.summary}` : ''}
              </p>
              <pre className="lo-plugin__result-body">{state.test.preview}</pre>
            </>
          ) : (
            <p className="lo-plugin__result-summary">
              <Icon name="alert" size={14} />
              {state.test.error ?? 'The test failed'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}