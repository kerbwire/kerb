# Notices

[Browser inventory](PACKAGE-LICENSES.json) covers each package and version in the frontend lockfile, including optional build binaries for other platforms. The esbuild and Rollup platform packages link to their parent tool notices at the same version. This inventory describes dependency inputs. The browser does not receive all of these packages.

[Shared code](SHARED-LICENSES.json) records the decimal.js and Zod packages imported through the shared client and normalization code from the root lockfile. The [font licenses](fonts/) apply to locally served typefaces. Kerb installs dependencies from pinned lockfiles. Dependency directories are excluded from this snapshot.

The dlv 1.1.3 and react-remove-scroll-bar 2.3.8 distributions list MIT in their package metadata but did not include separate license files in the checked install. Their notice arrays are empty. No text has been attributed to either author on their behalf.

From a clean checkout, run `bun --no-env-file scripts/check-notices.mjs` to compare the inventories against both lockfiles and confirm that referenced notices exist. The check runs without a network connection. It does not provide a legal opinion or establish which optional dependencies a specific browser loaded.

Official token and issuer logo sources are recorded in [../docs/LOGO-SOURCES.json](../docs/LOGO-SOURCES.json). These are third-party trademarks, not KERB-created logos; use here does not imply partnership or endorsement. KERB supplied/approved brand assets and generated art retain their applicable ownership and provider terms. No blanket open-source license for the project's own code or art is asserted by this package.
