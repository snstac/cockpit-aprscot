import { describe, expect, it, test } from 'vitest';
import { parseConfig, serializeConfig, redact, validateField } from './config';
import type { ConfigKey } from './conf';

describe('EnvironmentFile editing', () => {
    it.each([
        '', ' ', '\t leading and trailing \t', 'a=b=c', "it's quoted", '"inner"', '#tag;value',
        'a # b', 'a; b', 'C:\\private\\key\\', 'a\\"b', '$VAR and `cmd`', 'p@ss&word!', 'Åä航空',
        '\\$', '\\`', '\\n', '  \\ " \\  ', 'https://host/a?b=c&d=e#f',
    ])('saves and reloads %j without accumulating escapes', value => {
        const config = parseConfig('PYTAK_TLS_CLIENT_PASSWORD=old\n');
        const form = { ...config.values, PYTAK_TLS_CLIENT_PASSWORD: value };
        const text = serializeConfig(config, form);
        const reloaded = parseConfig(text);
        expect(reloaded.values).toEqual(form);
        expect(serializeConfig(reloaded, reloaded.values)).toBe(text);
    });

    it('edits only the effective key, preserving formatting, CRLF and no terminal newline', () => {
        const text = [
            ' # banner', '; more', '', 'UNKNOWN="other # value"', 'export X=abc=def',
            'COT_URL=tls://example:8089', 'DEBUG=no', '  export\tDEBUG = "yes"   # keep', 'OTHER=1',
        ].join('\r\n');
        const config = parseConfig(text);
        expect(config.values.DEBUG).toBe('yes');
        expect(config.values).not.toHaveProperty('UNKNOWN');
        expect(serializeConfig(config, config.values)).toBe(text);
        expect(serializeConfig(config, { ...config.values, DEBUG: 'false' })).toBe(text.replace('"yes"', '"false"'));
    });

    it('decodes escapes according to quote context, not by shell expansion', () => {
        const { values } = parseConfig([
            "PYTAK_TLS_CLIENT_PASSWORD='  $abc\\x  '", 'APRSIS_FILTER="a\\$b\\`c\\\\d\\q\\"e"', 'KISS_HOST=raw\\ value\\  # note',
            'APRSIS_HOST=--data=#x   ', 'APRSIS_PORT=', 'COT_STALE=""', "DEBUG=''",
        ].join('\n'));
        expect(values).toMatchObject({
            PYTAK_TLS_CLIENT_PASSWORD: '  $abc\\x  ',
            APRSIS_FILTER: 'a$b`c\\d\\q"e',
            KISS_HOST: 'raw value ',
            APRSIS_HOST: '--data=#x',
            APRSIS_PORT: '',
            COT_STALE: '',
            DEBUG: '',
        });
    });

    it('appends required and changed fields only, including explicit clears of nonempty defaults', () => {
        const config = parseConfig('# keep\r\n');
        const text = serializeConfig(config, { ...config.values, COT_STALE: '' });
        expect(text).toBe('# keep\r\n\r\n# Added by Cockpit APRSCOT\r\nCOT_URL=udp+wo://239.2.3.1:6969\r\nCOT_STALE=\r\n');
        expect(parseConfig(text).values.COT_STALE).toBe('');
    });

    it('distinguishes a comment after empty whitespace from a literal leading hash', () => {
        const config = parseConfig('APRSIS_HOST= # note\nPYTAK_TLS_CLIENT_PASSWORD=#tag');
        expect(config.values.APRSIS_HOST).toBe('');
        expect(config.values.PYTAK_TLS_CLIENT_PASSWORD).toBe('#tag');
        const text = serializeConfig(config, { ...config.values, APRSIS_HOST: 'new value' });
        expect(text).toContain('APRSIS_HOST= "new value" # note');
    });

    it.each(['DEBUG', '1BAD=x', 'DEBUG="unfinished', "DEBUG='no", 'DEBUG="x"oops', 'APRSIS_HOST=end\\',
        'UNKNOWN="multiline\nDEBUG=true\n"', 'PYTAK_TLS_CLIENT_PASSWORD=bad\0value', 'DEBUG=x\ry'])('refuses ambiguous line %j', line => {
        expect(() => parseConfig('# heading\n' + line)).toThrow(/Line 2/);
    });

    it.each(['\r', '\n', '\0'])('rejects unsafe form delimiters %j even during serialization', delimiter => {
        const config = parseConfig('');
        const form = { ...config.values, APRSIS_HOST: 'value' + delimiter + 'DEBUG=true' };
        expect(validateField('APRSIS_HOST', form.APRSIS_HOST)).not.toBe('');
        expect(() => serializeConfig(config, form)).toThrow(/Line breaks/);
    });
});

test('preserves mixed endings, quote styles, inline comments and final newline policy', () => {
    const original = "COT_URL='tcp://one:1' ; keep\r\nAPRSIS_FILTER= # empty\nDEBUG=false  # note";
    const config = parseConfig(original);
    const result = serializeConfig(config, { ...config.values, COT_URL: 'tls://two:2', DEBUG: 'true', COT_STALE: '2' });
    expect(result).toBe("COT_URL='tls://two:2' ; keep\r\nAPRSIS_FILTER= # empty\nDEBUG=true  # note\r\n\r\n# Added by Cockpit APRSCOT\r\nCOT_STALE=2");
});

test('masks commented, repeated and exported secrets, including unrecognized password keys', () => {
    const preview = redact('# APRSIS_PASSCODE=12345\r\nexport APRSIS_PASSCODE = "23456"\nTLS_KEY_PASSWORD=secret\nDEBUG=1');
    expect(preview).toBe('# APRSIS_PASSCODE=[redacted]\r\nexport APRSIS_PASSCODE =[redacted]\nTLS_KEY_PASSWORD=[redacted]\nDEBUG=1');
});

describe('APRSCOT validation', () => {
    const cases: [ConfigKey, string[], string[]][] = [
        ['APRSIS_HOST', ['localhost', 'rotate.aprs.net', '127.0.0.1'],
            ['.net', 'a..b', 'host-', '-host', '1.2.3.256', '127.0.0', 'host:80', 'a'.repeat(64) + '.net']],
        ['APRSIS_PORT', ['1', '65535'], ['0', '65536', '-1', '1.0', '3e2', ' 14580']],
        ['APRSIS_CALLSIGN', ['N0CALL', 'W6PW-10', 'SUNSET-15'], ['-1', 'N0CALL-16', 'N0CALL--1', 'ABC!', 'TOOLONG']],
        ['APRSIS_PASSCODE', ['-1', '0', '32767'], ['-2', '32768', '123456', '1.2', 'a']],
        ['APRSIS_FILTER', ['', 'default', 'r/90/-180/1 t/p', 'a/50/-120/30/-90', 'm/50 -p/CW', 's//#/T',
            'f/W6PW-10/50', 't/po/W6PW/10', 'b/N*/W*', 'g/APRS*', 'q//I', 'os/STATION01'],
        ['no', 'm/-1', 'f/bad', 'm/0', 'r/91/0/1', 'r/1/181/10', 'r/0/0', 'a/1/2/3', 't/z',
            't/p/1', 'b//', 's//', 'm/1\nDEBUG=true', 'p/xx\t', 'p/' + 'x'.repeat(511)]],
        ['COT_URL', ['tls://tak:8089', 'udp+wo://239.2.3.1:6969', 'tcp://[::1]:8087', 'https://h/x',
            'http://h', 'file:///tmp/cot.xml', 'log://stdout', 'udp+broadcast://255.255.255.255:6969'],
        ['', 'file://relative', 'log://invalid', 'https://bad\\host', 'https://:8080', 'tcp://host', 'udp://h:1/x',
            'tls://u:p@host:1', 'tls://host:0', 'tls://host:65536', 'tcp://h:', 'tcp://[:::]:80', 'tcp://bad..host:1',
            'https://a://b', 'udp://host:2.5', 'tcp://host:123#suffix']],
        ['COT_STALE', ['1', '604800'], ['0', '604801', '1.5', '5e2', '-1']],
    ];
    for (const [key, good, bad] of cases) {
        test.each(good)(key + ' accepts %j', value => expect(validateField(key, value)).toBe(''));
        test.each(bad)(key + ' rejects %j', value => expect(validateField(key, value)).not.toBe(''));
    }
});
