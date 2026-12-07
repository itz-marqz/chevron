# chevron-shop

Flask backend (`app.py`) + static storefront (`templates/index.html`, `static/`). Orders go to a Telegram manager bot.

Run tests: `python -m pytest -q`

## Anti-Sterile UI Rule

- "unslop" removes only cheap AI cliches: stock purple gradients, pointless blur/glow, uniform SaaS card grids, gradient text, emoji-as-icon labels.
- Unslop NEVER makes the UI boring or monotone.
- Unslop NEVER silently removes 3D, custom Canvas/WebGL scenes, or complex interactive elements.
- Any major redesign or removal of a visual feature requires 2-3 concept proposals, approved by Mark before implementation.

## Verification First

- Backend changes: must be verified by `pytest` (green before commit).
- Frontend changes: must be verified with Playwright MCP at 1440px and 390px viewports, with zero console errors.
- Do not declare a change done without the matching verification above.
