# Publishing

Nothing here is published yet.

1. Check everything, against real boxd too:

   ```sh
   npm ci
   npm run check
   BOXD_E2E=1 BOXD_API_KEY=bxd_... npm run test:live
   ```

   `npm run check` runs Biome (lint and format), `tsc`, the unit tests and an
   offline load test that builds `dist/` and runs `--help` and a `--dry-run`
   without a key. The live test creates and deletes small machines, runs
   against production unless `BOXD_BASE_URL` is set, and deletes every machine
   it creates.

2. Run the examples from the checkout:

   ```sh
   npm run build
   export BOXD_API_KEY=bxd_...
   export BOXD_OPENBOT_BIN="node dist/cli.js"
   ./examples/quickstart.sh
   ./examples/persistent-server.sh
   ./examples/parallel-forks.sh
   ```

   `BOXD_OPENBOT_BIN` makes the examples use the local build instead of `npx
   boxd-openbot`, which would fetch the published package. Then check in the
   boxd console that none of their machines is left.

3. Pack and look at the tarball:

   ```sh
   npm pack --dry-run
   npm pack
   ```

   `prepare` builds `dist/` first. The tarball holds `dist/`, `README.md`,
   `CHANGELOG.md`, `SECURITY.md`, `LICENSE` and `package.json`, and nothing
   else. The banner and examples stay in the repository.

4. Install the tarball the way users do and run the README quick start from
   it, so you test what users get:

   ```sh
   npm install -g ./boxd-openbot-0.1.0.tgz
   cd "$(mktemp -d)"
   boxd-openbot --help
   boxd-openbot create demo-openbot --delete-after 1h --dry-run
   ```

   Then run the real quick start once, sign in to the server, and destroy it.

5. Set the date in `CHANGELOG.md`. The first release ships `0.1.0` as it
   stands in `package.json`; bump `version` there for every later release.

6. Push the repository to
   [vkieling/boxd-openbot](https://github.com/vkieling/boxd-openbot). The
   README banner uses the relative path `assets/banner.png`; if npm does not
   render it on the package page, switch the image source to
   `https://raw.githubusercontent.com/vkieling/boxd-openbot/main/assets/banner.png`.
   Keep the unofficial note right under the title so it shows on npm too.

7. Publish with provenance, then tag. Provenance needs a supported CI runner
   (for example GitHub Actions with `id-token: write`), so run the publish
   there:

   ```sh
   npm publish --access public --provenance
   git tag v0.1.0 && git push --tags
   ```

8. Check that `npx boxd-openbot --help` and
   `npm install -g boxd-openbot` work from the registry, and that the npm page
   shows the README, the banner or its link, and the package's provenance
   attestation.
