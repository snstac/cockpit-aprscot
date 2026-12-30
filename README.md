# cockpit-aprscot — AIS vessel tracking for TAK, in your browser

A [Cockpit](https://cockpit-project.org/) web console plugin for
[APRSCOT](https://github.com/snstac/aprscot), the **APRS to TAK gateway**. Track
**ships and vessels via AIS** (RTL-SDR + AIS-catcher, 161.975/162.025 MHz) and display
them in **ATAK, WinTAK, iTAK, and TAK Server** as Cursor on Target — maritime domain
awareness for ports, waterways, search & rescue, and coastal operations. Service
control, `/etc/default/aprscot` configuration, TAK TLS certificates, and live status —
no SSH required.

# Installing

Install the `.deb` from the GitHub Releases page, or `make install` compiles and installs the package in `/usr/local/share/cockpit/`.

## Editing configuration and installing TLS files

The editor updates the last assignment for each changed setting in
`/etc/default/aprscot`. Use one assignment per line. Malformed quotes and
continuations block saving rather than risk rewriting another setting. If
someone else edits the file, copy any unsaved work before discarding edits
and reloading. A failed restart does not undo a successful save.

Upload separate PEM files (ASCII, up to 1 MiB each). For the first client
installation, select both the certificate and private key. A later rotation
can use an existing matching file in `/etc/aprscot/tls`. A CA bundle can be
installed independently. For encrypted PKCS#8 keys, enter
`PYTAK_TLS_CLIENT_PASSWORD` first. Saving stores credentials in the environment
file, not an encrypted secret store. Restrict access to this file.

The host needs Python 3 with SSL support and the `aprscot` group. The installer
checks certificate parsing and key matching, not trust or expiration. It stages
files privately and installs them as `root:aprscot` (0640). Installation
replaces files immediately, not when you save the configuration. Save to persist
their paths and restart to apply them.

## Offline checks

With Node.js 22.12 or newer, run `npm ci` and `npm run cockpit-lib` once to
retrieve pinned inputs. Then run `npm test -- --coverage`, `npm run typecheck`,
`npm run eslint -- --max-warnings 0`, `npm run stylelint -- --max-warnings 0`
and `NODE_ENV=production npm run build`. Vitest mocks Cockpit and runs the host
installer tests with Python 3 and the OpenSSL CLI using temporary directories.
No live service, administrator privileges or network are needed for the tests.

## The snstac TAK sensor ecosystem

Different sensor, same workflow — pick the gateway for your application; most have a
matching Cockpit plugin for browser-based management:

| Application | Gateway | Cockpit plugin |
|---|---|---|
| Aircraft via ADS-B (1090 MHz / 978 MHz UAT) | [adsbcot](https://github.com/snstac/adsbcot) | [cockpit-adsbcot](https://github.com/snstac/cockpit-adsbcot) |
| Ships & vessels via AIS | [aprscot](https://github.com/snstac/aprscot) | [cockpit-aprscot](https://github.com/snstac/cockpit-aprscot), [cockpit-aiscatcher](https://github.com/snstac/cockpit-aiscatcher) |
| Drone / UAS Remote ID (counter-UAS) | [dronecot](https://github.com/snstac/dronecot) | [cockpit-dronecot](https://github.com/snstac/cockpit-dronecot) |
| Own position via GPS/GNSS | [lincot](https://github.com/snstac/lincot) | [cockpit-lincot](https://github.com/snstac/cockpit-lincot), [cockpit-gps](https://github.com/snstac/cockpit-gps) |
| Radio direction finding (KrakenSDR) | [kraktak](https://github.com/snstac/kraktak) | — |
| APRS amateur radio | [aprscot](https://github.com/snstac/aprscot) | — |
| Weather stations | [windtak](https://github.com/snstac/windtak) | — |
| CoT routing / TAK Server bridging | [charontak](https://github.com/snstac/charontak) | — |

All gateways are built on [PyTAK](https://github.com/snstac/pytak), speak
**Cursor on Target (CoT)** to **ATAK, WinTAK, iTAK, TAK Server, and Mesh SA**, ship as
signed Debian/RPM packages at [snstac.github.io/packages](https://snstac.github.io/packages),
and come pre-installed on [AryaOS](https://github.com/snstac/aryaos), the
situational-awareness OS for Raspberry Pi.
