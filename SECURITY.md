# Security

Pipeline OS runs third-party-style apps in your browser, so the sandbox is the part that matters most:

- Each app runs in a module worker whose script is served with `Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval'`, so it can't fetch, open sockets or load scripts from another origin.
- Apps never talk to each other or to the page directly; every message goes through the kernel and is validated against a schema.
- Model weights and other assets are fetched by the kernel, not the app, and checked against the SHA-256 in the app's `pipe.json`.

If you find a way around any of this (an app that reaches the network, reads vault items it wasn't granted, or escapes its worker), please report it privately through **Security → Report a vulnerability** on the GitHub repository rather than in a public issue. Include the browser and version, and a pipeline or app that shows the problem.

This is a solo project that is updated occasionally, so replies may take a few days.
