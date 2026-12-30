/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import {
    DataList,
    DataListCell,
    DataListItem,
    DataListItemCells,
    DataListItemRow,
} from '@patternfly/react-core/dist/esm/components/DataList/index.js';
import {
    Card,
    CardBody,
    CardExpandableContent,
    CardHeader,
    CardTitle,
} from '@patternfly/react-core/dist/esm/components/Card/index.js';
import { Checkbox } from '@patternfly/react-core';

import cockpit from 'cockpit';

import type { ToastMessage } from '@snstac/cockpit-shared';

import { CONF_PARAMS, configKeys, type ConfigKey } from './conf';
import { parseConfig, redact, validateField, type Form } from './config';
import { controlService, errorMessage, poll, saveConfig, statusOutput, watchConfig, type Snapshot } from './backend';
import { ServiceCard } from './ServiceCard';
import { TlsCard } from './TlsCard';

const _ = cockpit.gettext;
const SERVICE_NAME = 'aprscot';

function StatusOutput() {
    const [output, setOutput] = useState('Loading...');
    useEffect(() => poll(statusOutput, (text, error) => {
        setOutput(text ?? _('Failed to get status output: ') + error);
    }), []);
    return (
        <pre
            style={{
                background: '#222',
                color: '#eee',
                padding: '1em',
                borderRadius: '4px',
                fontSize: '0.95em',
                overflowX: 'auto',
                maxHeight: 300,
            }}
        >
            {redact(output)}
        </pre>
    );
}

export const Application: React.FC = () => {
    const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
    const [envVarForm, setEnvVarForm] = useState<Form>(() => parseConfig('').values);
    const [formErrors, setFormErrors] = useState<Partial<Form>>({});
    const [configLoadError, setConfigLoadError] = useState('');
    const [reload, setReload] = useState(0);
    const [dirty, setDirty] = useState(false);
    const [tlsBusy, setTlsBusy] = useState(false);
    const editing = useRef(false);
    const lastRead = useRef<Snapshot | null>(null);

    const [toast, setToast] = useState<ToastMessage | null>(null);
    const [saveBusy, setSaveBusy] = useState(false);
    const [saveAndRestart, setSaveAndRestart] = useState(false);

    const [isConfigExpanded, setIsConfigExpanded] = useState(true);
    const [isDebugExpanded, setIsDebugExpanded] = useState(false);
    const [isAdvancedExpanded, setIsAdvancedExpanded] = useState(false);

    const [logsOutput, setLogsOutput] = useState<string>('');
    const logFollowProcess = useRef<{ close?:() => void } | null>(null);

    const applySnapshot = useCallback((next: Snapshot) => {
        setSnapshot(next);
        setEnvVarForm(next.config.values);
        setFormErrors({});
        setConfigLoadError('');
        setDirty(false);
        editing.current = false;
    }, []);

    useEffect(() => watchConfig(next => {
        if (lastRead.current?.tag === next.tag) return;
        lastRead.current = next;
        if (editing.current) {
            setConfigLoadError(_('Configuration changed on disk. Reload before saving.'));
            return;
        }
        applySnapshot(next);
    }, message => {
        lastRead.current = null;
        setConfigLoadError(_('Failed to read configuration file: ') + message + '.');
    }), [applySnapshot, reload]);

    function reloadConfig() {
        editing.current = false;
        lastRead.current = null;
        setSnapshot(null);
        setConfigLoadError('');
        setToast(null);
        setReload(n => n + 1);
    }

    function handleEnvVarChange(key: ConfigKey, value: string) {
        editing.current = true;
        setEnvVarForm(prev => ({ ...prev, [key]: value }));
        setFormErrors(prev => ({ ...prev, [key]: validateField(key, value) }));
        setDirty(true);
    }

    function renderField(key: ConfigKey) {
        const def = CONF_PARAMS[key];
        const secret = key === 'APRSIS_PASSCODE' || key === 'PYTAK_TLS_CLIENT_PASSWORD';
        const choices = def.type === 'boolean' ? ['true', 'false'] : def.options;
        const props = {
            id: 'envvar-input-' + key,
            value: envVarForm[key],
            disabled: saveBusy || tlsBusy || !snapshot,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => handleEnvVarChange(key, event.target.value),
        };
        const label = (
            <DataListCell key="label">
                <label id={'envvar-' + key} htmlFor={props.id}>
                    <strong>{key}</strong>
                    {def.required && <span style={{ color: 'red', marginLeft: 8 }}>{_('Required')}</span>}
                    <div style={{ fontSize: '0.95em' }}>{def.description}</div>
                    <div style={{ fontSize: 'smaller' }}>
                        {_('Default')}: <code>{def.defaultValue}</code>
                        {def.range && ` (${_('Range')}: ${def.range[0]} - ${def.range[1]})`}
                        {def.options && ` (${_('Options')}: ${def.options.join(', ')})`}
                    </div>
                </label>
            </DataListCell>
        );
        const input = (
            <DataListCell key="input">
                {choices
                    ? (
                        <select {...props}>
                            {!choices.includes(props.value) && <option value={props.value}>{props.value}</option>}
                            {choices.map(value => (
                                <option key={value} value={value}>
                                    {value === 'true' ? _('True') : value === 'false' ? _('False') : value}
                                </option>
                            ))}
                        </select>
                    )
                    : (
                        <input
                            {...props}
                            type={secret ? 'password' : def.type === 'number' ? 'number' : 'text'}
                            min={def.range?.[0]}
                            max={def.range?.[1]}
                            style={{ fontFamily: 'monospace' }}
                        />
                    )}
                {formErrors[key] && <div style={{ color: 'red' }}>{formErrors[key]}</div>}
            </DataListCell>
        );
        return (
            <DataListItem key={key} aria-labelledby={'envvar-' + key}>
                <DataListItemRow>
                    <DataListItemCells dataListCells={[label, input]} />
                </DataListItemRow>
            </DataListItem>
        );
    }

    const blocked = saveBusy || tlsBusy || !snapshot?.tag || !!configLoadError;

    async function handleEnvVarFormSubmit(event: React.FormEvent) {
        event.preventDefault();
        if (blocked || !snapshot || !lastRead.current) return;
        const errors: Partial<Form> = {};
        for (const key of configKeys) {
            const error = validateField(key, envVarForm[key]);
            if (error) errors[key] = error;
        }
        setFormErrors(errors);
        if (Object.keys(errors).length) {
            setToast({ variant: 'danger', title: _('Fix validation errors before saving.') });
            return;
        }

        editing.current = true;
        setSaveBusy(true);
        const before = lastRead.current;
        try {
            const saved = await saveConfig(snapshot, envVarForm);
            // A watch event can arrive before replace resolves, including our own write.
            if (lastRead.current === before) lastRead.current = saved;
            applySnapshot(saved);
            if (!saved.tag || lastRead.current?.tag !== saved.tag) {
                setConfigLoadError(_('Configuration saved, but the current revision could not be verified. Reload before saving or restarting.'));
                setToast(null);
                setSaveBusy(false);
                return;
            }
        } catch (err) {
            editing.current = dirty;
            const message = errorMessage(err);
            if (err && typeof err === 'object' && 'problem' in err && err.problem === 'change-conflict')
                setConfigLoadError(message);
            setToast({ variant: 'danger', title: _('Failed to update configuration file: ') + message });
            setSaveBusy(false);
            return;
        }

        if (saveAndRestart) {
            try {
                await controlService('restart');
                setToast({ variant: 'success', title: _('Configuration saved and service restarted.') });
            } catch (err) {
                setToast({ variant: 'warning', title: _('Saved, but restart failed: ') + errorMessage(err) });
            }
        } else {
            setToast({ variant: 'success', title: _('Configuration saved.') });
        }
        setSaveBusy(false);
    }

    function showServiceLogs(): void {
        cockpit
                .spawn(['journalctl', '-u', SERVICE_NAME, '--no-pager', '--since', 'today'], {
                    superuser: 'try', err: 'message',
                })
                .then((output: string) => {
                    setLogsOutput(output || _('No logs found for this service.'));
                })
                .catch((err: unknown) => {
                    setLogsOutput(_('Failed to retrieve service logs: ') + errorMessage(err));
                });
    }

    function stopFollowingLogs(): void {
        if (logFollowProcess.current && typeof logFollowProcess.current.close === 'function') {
            logFollowProcess.current.close();
            logFollowProcess.current = null;
            setLogsOutput(_('Stopped following logs.'));
        } else {
            setLogsOutput(_('Not currently following logs.'));
        }
    }

    function followServiceLogs(): void {
        if (logFollowProcess.current) {
            setLogsOutput(_('Already following logs.'));
            return;
        }
        setLogsOutput('');
        const proc = cockpit.spawn(['journalctl', '-u', SERVICE_NAME, '-f', '--no-pager'], {
            superuser: 'try', err: 'message',
        });
        logFollowProcess.current = proc;
        proc.stream((data: string) => {
            if (logFollowProcess.current === proc) setLogsOutput(prev => prev + data);
        });
        proc.done(() => {
            if (logFollowProcess.current === proc) logFollowProcess.current = null;
        });
        proc.fail(err => {
            if (logFollowProcess.current !== proc) return;
            setLogsOutput(_('Failed to follow logs: ') + errorMessage(err));
            logFollowProcess.current = null;
        });
    }

    useEffect(() => {
        return () => {
            if (logFollowProcess.current && typeof logFollowProcess.current.close === 'function')
                logFollowProcess.current.close();
        };
    }, []);

    const dismissToast = useCallback(() => setToast(null), []);

    function onTlsInstalled(paths: Partial<Form>) {
        editing.current = true;
        setEnvVarForm(prev => ({ ...prev, ...paths }));
        setDirty(true);
        setToast({ variant: 'success', title: _('TLS files installed. Save the configuration to apply the paths.') });
    }

    return (
        <div data-testid="aprscot-app">
            {toast && (
                <Alert
                    variant={toast.variant}
                    title={toast.title}
                    style={{ marginBottom: '1rem' }}
                    actionClose={
                        <button
                            type="button"
                            className="pf-c-button pf-m-plain"
                            onClick={dismissToast}
                            aria-label={_('Dismiss')}
                        >
                            ×
                        </button>
                    }
                />
            )}

            <ServiceCard onToast={setToast} disabled={saveBusy || tlsBusy} />
            <TlsCard
                disabled={blocked}
                password={envVarForm.PYTAK_TLS_CLIENT_PASSWORD}
                onBusy={setTlsBusy}
                onInstalled={paths => onTlsInstalled(paths)}
            />

            <Card
                className="aprscot-expandable-card"
                isExpanded={isConfigExpanded}
                data-testid="aprscot-config-card"
            >
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsConfigExpanded(!isConfigExpanded)}
                    toggleButtonProps={{
                        id: 'aprscot-config-expand',
                        'aria-label': isConfigExpanded
                            ? _('Collapse configuration')
                            : _('Expand configuration'),
                    }}
                >
                    <CardTitle>
                        {_('Configuration')} {dirty ? `(${_('unsaved changes')})` : ''}
                    </CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    {configLoadError && (
                        <Alert variant="warning" title={configLoadError}>
                            <button type="button" disabled={saveBusy || tlsBusy} onClick={() => reloadConfig()}>
                                {dirty ? _('Discard edits and reload') : _('Reload configuration')}
                            </button>
                        </Alert>
                    )}
                    <form onSubmit={event => handleEnvVarFormSubmit(event)} noValidate>
                        <div className="aprscot-config-form-layout" data-testid="aprscot-config-form-layout">
                            <div className="aprscot-config-body-scroll" data-testid="aprscot-config-scroll">
                                <DataList aria-label={_('Environment Variable Configuration')}>
                                    {configKeys.map(key => renderField(key))}
                                </DataList>
                            </div>
                            <div className="aprscot-config-actions">
                                <Checkbox
                                id="aprscot-save-restart"
                                label={_('Restart aprscot after save')}
                                isChecked={saveAndRestart}
                                onChange={(_ev, checked) => setSaveAndRestart(checked)}
                                />
                                <button
                                type="submit"
                                className="pf-c-button pf-m-primary"
                                style={{ marginTop: '1em', display: 'block' }}
                                disabled={blocked}
                                >
                                    {saveBusy ? _('Saving…') : _('Validate & Save')}
                                </button>
                            </div>
                        </div>
                    </form>
                </CardExpandableContent>
            </Card>

            <Card className="aprscot-expandable-card" isExpanded={isDebugExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsDebugExpanded(!isDebugExpanded)}
                    toggleButtonProps={{
                        id: 'aprscot-debug-expand',
                        'aria-label': isDebugExpanded
                            ? _('Collapse debug')
                            : _('Expand debug'),
                    }}
                >
                    <CardTitle>{_('Debug Logs')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <CardTitle>{_('Status Output')}</CardTitle>
                        <StatusOutput />
                        <CardTitle>{_('Service Logs')}</CardTitle>
                        <div
                            style={{
                                display: 'flex',
                                gap: '1em',
                                flexWrap: 'wrap',
                                marginBottom: '1em',
                            }}
                        >
                            <button
                                type="button"
                                className="pf-c-button pf-m-primary"
                                onClick={() => showServiceLogs()}
                            >
                                {_('Show Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => followServiceLogs()}
                            >
                                {_('Follow Logs')}
                            </button>
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                onClick={() => stopFollowingLogs()}
                            >
                                {_('Stop Following')}
                            </button>
                        </div>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {redact(logsOutput) || _('No logs to display.')}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>

            <Card className="aprscot-expandable-card" isExpanded={isAdvancedExpanded}>
                <CardHeader
                    className="ct-card-expandable-header"
                    onExpand={() => setIsAdvancedExpanded(!isAdvancedExpanded)}
                    toggleButtonProps={{
                        id: 'aprscot-advanced-expand',
                        'aria-label': isAdvancedExpanded
                            ? _('Collapse advanced')
                            : _('Expand advanced'),
                    }}
                >
                    <CardTitle>{_('Advanced Details')}</CardTitle>
                </CardHeader>
                <CardExpandableContent>
                    <CardBody>
                        <strong>{_('Raw Configuration File Contents (secrets redacted)')}:</strong>
                        <pre
                            style={{
                                background: '#222',
                                color: '#eee',
                                padding: '1em',
                                borderRadius: '4px',
                                fontSize: '0.95em',
                                overflowX: 'auto',
                                maxHeight: 300,
                                minHeight: 100,
                            }}
                        >
                            {redact(snapshot?.config.lines.join('\n') ?? '')}
                        </pre>
                    </CardBody>
                </CardExpandableContent>
            </Card>
        </div>
    );
};
