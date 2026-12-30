import { beforeEach, expect, test, vi } from 'vitest';
import cockpit, { mock } from './__mocks__/cockpit';
import { controlService, errorMessage, saveConfig, serviceState, statusOutput, watchConfig } from './backend';
import { parseConfig } from './config';

beforeEach(() => mock.reset());

test('missing tags and malformed input never become a usable snapshot', async () => {
    const read = vi.fn();
    const error = vi.fn();
    const stop = watchConfig(read, error);
    expect(read).toHaveBeenCalledOnce();
    const notify = mock.state.watchers[0].cb;
    notify('DEBUG=true', null);
    notify(null, 'tag');
    notify('DEBUG="open', 'tag');
    expect(error.mock.calls.flat()).toEqual(['Missing file data or version.', 'Missing file data or version.', 'Line 1: Unterminated quoted value.']);
    expect(read).toHaveBeenCalledOnce();
    stop?.();
    const config = parseConfig('');
    await expect(saveConfig({ config, tag: '' }, config.values)).rejects.toThrow(/Reload/);
    expect(mock.state.replaces).toEqual([]);
});

test('reports synchronous file setup errors', () => {
    vi.spyOn(cockpit, 'file').mockImplementationOnce(() => { throw new Error('bridge unavailable') });
    const error = vi.fn();
    watchConfig(vi.fn(), error);
    expect(error).toHaveBeenCalledWith('bridge unavailable');
});

test.each([
    [{ problem: 'access-denied' }, 'access-denied'], [{ name: 'org.freedesktop.DBus.Error.NoReply' }, 'org.freedesktop.DBus.Error.NoReply'],
    [{ exit_status: 1 }, 'Exit status 1'], [null, 'Unknown Cockpit error'], [{}, 'Unknown Cockpit error'],
] as const)('formats Cockpit errors: %j', (error, message) => expect(errorMessage(error)).toBe(message));

test.each([
    ['LoadState', 'not-found', /not installed/],
    ['LoadState', 'masked', /masked/],
    ['SubState', undefined, /Missing systemd property: SubState/],
] as const)('closes the bus on invalid %s (%j)', async (key, value, reason) => {
    mock.state.dbusProperties[key] = value;
    await expect(serviceState(new AbortController().signal)).rejects.toThrow(reason);
    expect(mock.state.dbusClosed).toBe(1);
});

test('reports transient states and keeps only HTTP documentation', async () => {
    Object.assign(mock.state.dbusProperties, {
        ActiveState: 'activating', Description: 'Gateway', Documentation: ['man:ignored', 'https://example.org/'],
    });
    await expect(serviceState(new AbortController().signal)).resolves.toMatchObject({
        transitioning: true, description: 'Gateway', docs: 'https://example.org/',
    });
});

test('reports missing units and empty status output', async () => {
    mock.state.spawnHandler = () => Object.assign(new Error('exit'), { exit_status: 4 });
    await expect(controlService('restart')).rejects.toThrow(/aprscot.service was not found/);
    mock.state.spawnHandler = () => '';
    await expect(statusOutput(new AbortController().signal)).rejects.toThrow(/No status/);
});

test('preserves useful systemctl output on inactive exit status 3', async () => {
    mock.state.spawnHandler = () => 'pending';
    const output = statusOutput(new AbortController().signal);
    const proc = mock.callsFor('systemctl')[0];
    proc.emit('Active: inactive (dead)');
    proc.error(Object.assign(new Error('inactive'), { exit_status: 3 }));
    await expect(output).resolves.toBe('Active: inactive (dead)');
});
