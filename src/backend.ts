import cockpit from 'cockpit';
import { parseConfig, serializeConfig, type Config, type Form } from './config';

const path = '/etc/default/aprscot';
const unit = 'aprscot';
const options = { superuser: 'try', err: 'message' } as const;

export function errorMessage(error: unknown): string {
    if (typeof error === 'string' && error.trim()) return error;
    if (error && typeof error === 'object') {
        if ('problem' in error && error.problem === 'change-conflict')
            return 'Configuration changed on disk. Reload before saving.';
        if ('message' in error && typeof error.message === 'string' && error.message.trim()) return error.message;
        if ('problem' in error && typeof error.problem === 'string') return error.problem;
        if ('name' in error && typeof error.name === 'string') return error.name;
        if ('exit_status' in error && typeof error.exit_status === 'number') return `Exit status ${error.exit_status}`;
    }
    return 'Unknown Cockpit error';
}

export type Snapshot = { config: Config; tag: string };

// Cockpit watch supplies the initial read and the version tag together.
export function watchConfig(onRead: (snapshot: Snapshot) => void, onError: (message: string) => void) {
    try {
        const file = cockpit.file(path, { superuser: 'try' });
        const watch = file.watch((data, tag, error) => {
            try {
                if (error) throw error;
                if (!tag || (data === null) !== (tag === '-')) throw new Error('Missing file data or version.');
                onRead({ config: parseConfig(data ?? ''), tag });
            } catch (err) {
                onError(errorMessage(err));
            }
        });
        return () => watch.remove();
    } catch (err) {
        onError(errorMessage(err));
    }
}

export async function saveConfig(snapshot: Snapshot, form: Form): Promise<Snapshot> {
    if (!snapshot.tag) throw new Error('Reload the configuration before saving.');
    const content = serializeConfig(snapshot.config, form);
    const config = parseConfig(content);
    const tag = await cockpit.file(path, { superuser: 'try' }).replace(content, snapshot.tag);
    return { config, tag };
}

export type Action = 'start' | 'stop' | 'restart' | 'enable' | 'disable';

export async function controlService(action: Action) {
    try {
        await cockpit.spawn(['systemctl', action, unit], options);
    } catch (err) {
        if (err && typeof err === 'object' && 'exit_status' in err && err.exit_status === 4)
            throw new Error('aprscot.service was not found. Check the APRSCOT installation.');
        throw err;
    }
}

export async function serviceState(signal: AbortSignal) {
    const client = cockpit.dbus('org.freedesktop.systemd1', { superuser: 'try' });
    const close = () => client.close();
    signal.addEventListener('abort', close);
    try {
        const [reply] = await client.call(
            '/org/freedesktop/systemd1/unit/aprscot_2eservice',
            'org.freedesktop.DBus.Properties', 'GetAll', ['org.freedesktop.systemd1.Unit'],
            { timeout: 10000 }
        );
        const properties = reply as Record<string, { v?: unknown }> | undefined;
        const field = (name: string) => {
            const value = properties?.[name]?.v;
            if (typeof value !== 'string' || !value.trim()) throw new Error('Missing systemd property: ' + name);
            return value;
        };
        const load = field('LoadState');
        if (load === 'not-found') throw new Error('aprscot.service is not installed.');
        if (load !== 'loaded') throw new Error('Cannot load aprscot.service: ' + load);
        const active = field('ActiveState');
        const description = properties?.Description?.v;
        const docs = properties?.Documentation?.v;
        return {
            load,
            active,
            sub: field('SubState'),
            enabled: field('UnitFileState'),
            transitioning: !['active', 'inactive', 'failed'].includes(active),
            description: typeof description === 'string' ? description : 'aprscot.service',
            docs: (Array.isArray(docs) && docs.find((url: unknown): url is string => typeof url === 'string' && /^https?:\/\//.test(url))) ||
                'https://github.com/snstac/aprscot',
        };
    } finally {
        signal.removeEventListener('abort', close);
        if (!signal.aborted) close();
    }
}

export async function statusOutput(signal: AbortSignal) {
    // Cockpit rejects on exit 3 even though systemctl printed useful inactive/failed diagnostics.
    let output = '';
    const proc = cockpit.spawn(['systemctl', 'status', unit, '--no-pager'], options);
    const close = () => proc.close('cancelled');
    signal.addEventListener('abort', close);
    proc.stream(chunk => { output += chunk });
    try {
        const tail = await proc;
        output += tail;
    } catch (err) {
        if (!output.trim() || !err || typeof err !== 'object' || !('exit_status' in err) || err.exit_status !== 3)
            throw err;
    } finally {
        signal.removeEventListener('abort', close);
    }
    if (!output.trim()) throw new Error('No status output from systemd.');
    return output;
}

// Skip ticks while a previous read is pending. Closing the card cancels that read.
export function poll<T>(read: (signal: AbortSignal) => Promise<T>, update: (value: T | null, error: string) => void) {
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    async function refresh() {
        if (pending) return;
        pending = true;
        try {
            const value = await read(signal);
            if (!signal.aborted) update(value, '');
        } catch (err) {
            if (!signal.aborted) update(null, errorMessage(err));
        } finally {
            pending = false;
        }
    }
    refresh();
    const timer = setInterval(refresh, 4000);
    return () => {
        clearInterval(timer);
        controller.abort();
    };
}
