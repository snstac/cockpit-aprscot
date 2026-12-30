/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 *
 * In-memory stand-in for the `cockpit` module, used only by the unit tests
 * (vitest.config.ts aliases `cockpit` to this file). It models just the API
 * surface this plugin and @snstac/cockpit-shared touch: gettext, file()
 * read/replace/watch, spawn() as a promise with stream/done/fail/close, and
 * dbus() calls for the service card.
 */

type SuperuserMode = 'require' | 'try' | null | undefined;
type Callback = (...args: unknown[]) => void;

export interface FakeProcess extends Promise<string> {
    input(data: string): FakeProcess;
    stream(cb: (data: string) => void): FakeProcess;
    done(cb: Callback): FakeProcess;
    fail(cb: Callback): FakeProcess;
    close(problem?: string): void;
}

/** What a spawn handler returns: output, an Error to reject with, or 'pending' to never settle. */
export type SpawnResult = string | Error | 'pending';
export type SpawnHandler = (args: string[], options?: { superuser?: SuperuserMode }) => SpawnResult;

export interface SpawnCall {
    stdin?: string;
    args: string[];
    options?: { superuser?: SuperuserMode; err?: string };
    /** Push data to stream() callbacks of this process. */
    emit(data: string): void;
    /** Settle the process successfully, firing done(). */
    finish(output?: string): void;
    /** Reject the process, firing fail(). */
    error(err: Error): void;
    closed: boolean;
}

interface FileWatcher {
    path: string;
    cb: Callback;
    removed: boolean;
}

const state = {
    files: new Map<string, string>(),
    tags: new Map<string, string>(),
    replaces: [] as Array<{ path: string; tag?: string }>,
    revision: 0,
    afterReplace: null as (() => void) | null,
    readErrors: new Map<string, Error>(),
    replaceErrors: new Map<string, Error>(),
    watchers: [] as FileWatcher[],
    spawnHandler: ((): SpawnResult => '') as SpawnHandler,
    spawnCalls: [] as SpawnCall[],
    dbusProperties: {} as Record<string, unknown>,
    dbusError: null as Error | null,
    dbusCalls: 0,
    dbusClosed: 0,
    dbusPending: null as Promise<unknown[]> | null,
};

function makeProcess(args: string[], options?: SpawnCall['options']): FakeProcess {
    const streamCbs: Array<(data: string) => void> = [];
    const doneCbs: Callback[] = [];
    const failCbs: Callback[] = [];
    let settle!: (v: string) => void;
    let fail!: (e: Error) => void;
    const promise = new Promise<string>((resolve, reject) => {
        settle = resolve;
        fail = reject;
    });
    // Callers that only use stream/done/fail must not trigger an unhandled rejection.
    promise.catch(() => {});

    const call: SpawnCall = {
        args,
        ...(options ? { options } : {}),
        closed: false,
        emit: data => streamCbs.forEach(cb => cb(data)),
        finish: (output = '') => {
            settle(output);
            doneCbs.forEach(cb => cb(output));
        },
        error: err => {
            fail(err);
            failCbs.forEach(cb => cb(err));
        },
    };
    state.spawnCalls.push(call);

    const proc = promise as FakeProcess;
    proc.input = data => { call.stdin = data; return proc };
    proc.stream = cb => { streamCbs.push(cb); return proc };
    proc.done = cb => { doneCbs.push(cb); return proc };
    proc.fail = cb => { failCbs.push(cb); return proc };
    proc.close = () => { call.closed = true };

    const result = state.spawnHandler(args, options);
    if (result instanceof Error)
        queueMicrotask(() => call.error(result));
    else if (result !== 'pending')
        queueMicrotask(() => call.finish(result));
    return proc;
}

function tagOf(path: string) {
    return state.files.has(path) ? state.tags.get(path) ?? 'original' : '-';
}

function notify(w: FileWatcher) {
    const error = state.readErrors.get(w.path);
    if (error) w.cb(null, null, error);
    else w.cb(state.files.get(w.path) ?? null, tagOf(w.path));
}

function notifyWatchers(path: string): void {
    for (const w of state.watchers) {
        if (!w.removed && w.path === path)
            notify(w);
    }
}

const cockpit = {
    gettext: (message: string): string => message,

    file(path: string) {
        return {
            async replace(content: string, tag: string): Promise<string> {
                state.replaces.push({ path, tag });
                if (tag !== tagOf(path))
                    throw Object.assign(new Error('stale file'), { problem: 'change-conflict' });
                const err = state.replaceErrors.get(path);
                if (err)
                    throw err;
                state.files.set(path, content);
                state.tags.set(path, String(++state.revision));
                const saved = tagOf(path);
                state.afterReplace?.();
                return saved;
            },
            watch(cb: Callback) {
                const w: FileWatcher = { path, cb, removed: false };
                state.watchers.push(w);
                notify(w);
                return { remove: () => { w.removed = true } };
            },
        };
    },

    spawn(args: string[], options?: SpawnCall['options']): FakeProcess {
        return makeProcess(args, options);
    },

    dbus() {
        return {
            async call(_path: string, _iface: string, method: string): Promise<unknown[]> {
                state.dbusCalls++;
                if (method !== 'GetAll') throw new Error('Unexpected method');
                if (state.dbusError)
                    throw state.dbusError;
                return state.dbusPending ?? [Object.fromEntries(Object.entries(state.dbusProperties).map(([key, v]) => [key, { v }]))];
            },
            close: () => { state.dbusClosed++ },
        };
    },
};

/** Test-only controls for the fake. */
export const mock = {
    state,
    reset(): void {
        state.files.clear();
        state.tags.clear();
        state.replaces = [];
        state.revision = 0;
        state.afterReplace = null;
        state.dbusCalls = state.dbusClosed = 0;
        state.dbusPending = null;
        state.readErrors.clear();
        state.replaceErrors.clear();
        state.watchers = [];
        state.spawnHandler = () => '';
        state.spawnCalls = [];
        state.dbusProperties = {
            ActiveState: 'active',
            SubState: 'running',
            LoadState: 'loaded',
            UnitFileState: 'enabled',
        };
        state.dbusError = null;
    },
    /** Write a file as if changed outside the page, and fire its watchers. */
    externalWrite(path: string, content: string): void {
        state.files.set(path, content);
        state.tags.set(path, String(++state.revision));
        notifyWatchers(path);
    },
    activeWatchers(path: string): number {
        return state.watchers.filter(w => !w.removed && w.path === path).length;
    },
    callsFor(command: string): SpawnCall[] {
        return state.spawnCalls.filter(c => c.args[0] === command);
    },
};

mock.reset();

export default cockpit;
