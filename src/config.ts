import { CONF_PARAMS, configKeys, type ConfigKey } from './conf';

export type Form = Record<ConfigKey, string>;
type Assignment = { index: number; prefix: string; suffix: string; quote: string };
export type Config = {
    lines: string[];
    values: Form;
    assignments: Partial<Record<ConfigKey, Assignment>>;
};

const keys = new Set<string>(configKeys);
const isKnown = (key: string): key is ConfigKey => keys.has(key);

function checkLine(value: string) {
    if (/[\r\n\0]/.test(value))
        throw new Error('Line breaks and NUL are not allowed.');
}

// Support one physical line per assignment. Never interpret the next line of a
// continuation as an independent setting, even for an unfamiliar variable.
function readValue(raw: string) {
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : '';
    let value = '';
    let pending = '';
    for (let i = quote.length; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === quote) {
            const suffix = raw.slice(i + 1);
            if (!/^(?:[ \t]+[#;].*|[ \t]*)$/.test(suffix))
                throw new Error('Unexpected text after closing quote.');
            return { value, suffix };
        }
        if (!quote && (ch === ' ' || ch === '\t')) {
            pending += ch;
            continue;
        }
        if (pending && (ch === '#' || ch === ';'))
            return { value, suffix: pending + raw.slice(i) };
        value += pending;
        pending = '';
        if (ch === '\\' && quote !== "'") {
            const next = raw[++i];
            if (!next)
                throw new Error('Unsupported continuation or trailing escape.');
            if (quote && !'\\"$`'.includes(next)) value += '\\';
            value += next;
        } else {
            value += ch;
        }
    }
    if (quote) throw new Error('Unterminated quoted value.');
    return { value, suffix: pending };
}

export function parseConfig(content: string): Config {
    const lines = content.split('\n');
    const values = Object.fromEntries(configKeys.map(key => [key, CONF_PARAMS[key].defaultValue])) as Form;
    const assignments: Config['assignments'] = {};
    lines.forEach((line, index) => {
        const text = line.replace(/\r$/, '');
        try {
            checkLine(text);
            if (/^\s*(?:[#;]|$)/.test(text)) return;
            const match = /^([ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*)(.*)$/s.exec(text);
            if (!match) throw new Error('Expected NAME=value.');
            const [, prefix, key, raw] = match;
            const emptyWithComment = /[ \t]$/.test(prefix) && /^[#;]/.test(raw);
            const { value, suffix } = emptyWithComment ? { value: '', suffix: ' ' + raw } : readValue(raw);
            if (isKnown(key)) {
                // As in systemd, the last assignment wins. Keep earlier ones intact.
                const quote = /^['"]/.test(raw) ? raw[0] : '';
                assignments[key] = { index, prefix, quote, suffix: suffix + line.slice(text.length) };
                values[key] = value;
            }
        } catch (error) {
            const reason = String(error).replace(/^Error: /, '');
            throw new Error(`Line ${index + 1}: ${reason}`);
        }
    });
    return { lines, values, assignments };
}

function quoteValue(value: string, quote = '') {
    checkLine(value);
    if (quote === "'" && !value.includes("'")) return "'" + value + "'";
    if (!quote && /^[\w@%+=:,./-]*$/.test(value)) return value;
    return '"' + value.replace(/[\\"$`]/g, '\\$&') + '"';
}

export function serializeConfig(config: Config, form: Form): string {
    const lines = [...config.lines];
    const added: string[] = [];
    for (const key of configKeys) {
        const value = form[key];
        const assignment = config.assignments[key];
        if (assignment) {
            if (value !== config.values[key]) {
                const { index, prefix, suffix, quote } = assignment;
                lines[index] = prefix + quoteValue(value, quote) + suffix;
            }
        } else if (CONF_PARAMS[key].required || value !== CONF_PARAMS[key].defaultValue) {
            added.push(`${key}=${quoteValue(value)}`);
        }
    }
    const original = lines.join('\n');
    if (!added.length) return original;
    const newline = original.includes('\r\n') ? '\r\n' : '\n';
    const trailing = !original || original.endsWith('\n');
    const separator = trailing ? newline : newline + newline;
    return original + separator + ['# Added by Cockpit APRSCOT', ...added].join(newline) + (trailing ? newline : '');
}

// Mask every occurrence, including duplicate, commented and unrecognized TLS settings.
export function redact(text: string) {
    return text.replace(/\b(\w*(?:PASSCODE|PASSWORD|PASSPHRASE)[ \t]*=)[^\r\n]*/gi, '$1[redacted]');
}

function validHost(host: string) {
    if (/^\[[\da-f:.]+\]$/i.test(host)) {
        try {
            return !!new URL('http://' + host).hostname;
        } catch {
            return false;
        }
    }
    const labels = host.split('.');
    if (/^[\d.]+$/.test(host))
        return labels.length === 4 && labels.every(label => /^(?:0|[1-9]\d{0,2})$/.test(label) && Number(label) <= 255);
    return host.length <= 253 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

function validDestination(value: string) {
    const [scheme, rest] = value.split('://');
    if (value.includes('\\') || value.lastIndexOf('://') !== scheme.length) return false;
    if (scheme === 'file') return /^\/[^/]/.test(rest);
    if (scheme === 'log') return /^(?:stdout|stderr|\/[^/].*)$/.test(rest);
    const http = scheme === 'http' || scheme === 'https';
    const match = /^(\[[^\]]+\]|[^:/?#]+)(?::(\d{1,5}))?([/?#].*)?$/.exec(rest);
    if (!match || !validHost(match[1])) return false;
    const [, , port, suffix] = match;
    if (!http && (suffix || !port)) return false;
    return !port || (Number(port) > 0 && Number(port) <= 65535);
}

// APRSCOT supplies the "filter" prefix. See https://www.aprs-is.net/javAPRSFilter.aspx
function validFilter(value: string) {
    if (value === 'default') return true;
    const positive = (s: string) => /^\d+(?:\.\d+)?$/.test(s) && Number.isFinite(Number(s)) && Number(s) > 0;
    return value.split(/ +/).every(term => {
        if (!/^-?(?:os|[rabpoustdemgqf])\/[!-~]+$/.test(term)) return false;
        const [kind, ...args] = term.replace(/^-/, '').split('/');
        if (kind === 'm') return args.length === 1 && positive(args[0]);
        if (kind === 'f') return args.length === 2 && !!args[0] && positive(args[1]);
        if (kind === 't') return /^[poimqstunw]+$/.test(args[0]) &&
            (args.length === 1 || (args.length === 3 && !!args[1] && positive(args[2])));
        if (kind === 'r' || kind === 'a') {
            const coordinates = kind === 'r' ? 2 : 4;
            return args.length === (kind === 'r' ? 3 : 4) &&
                args.slice(0, coordinates).every((n, i) => /^-?\d+(?:\.\d+)?$/.test(n) && Math.abs(Number(n)) <= (i % 2 ? 180 : 90)) &&
                (kind === 'a' || positive(args[2]));
        }
        return kind === 's' || kind === 'q' ? args.some(Boolean) : args.every(Boolean);
    });
}

export function validateField(key: ConfigKey, value: string): string {
    const def = CONF_PARAMS[key];
    if (!value && !def.required) return '';
    if (/[\r\n\0]/.test(value) || (def.validation && !def.validation.test(value))) return 'Invalid value';
    if (def.range && (Number(value) < def.range[0] || Number(value) > def.range[1]))
        return 'Value must be between ' + def.range[0] + ' and ' + def.range[1];
    if ((key === 'APRSIS_PASSCODE' && Number(value) > 32767) ||
        (key === 'APRSIS_HOST' && !validHost(value)) ||
        (key === 'APRSIS_FILTER' && !validFilter(value)) ||
        (key === 'COT_URL' && !validDestination(value)))
        return 'Invalid value';
    return '';
}
