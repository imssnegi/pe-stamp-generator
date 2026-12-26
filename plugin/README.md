# Stamper plugin submission draft (CivilXR)

This package contains the public remote MCP configuration, publisher/listing
metadata, original icon assets, and five positive / three negative review
scenarios. No accounts, secrets, or reviewer credentials are included.
The MCP server accepts jurisdiction codes only and never generates official
credentials, signs documents, or asks for license or name identifiers.

## Prepare submission
1. Confirm https://stamper.cloud.run/mcp is live and test the tools.
2. Verify CivilXR's developer identity in the OpenAI Platform Dashboard; use
   ssn@dotmail.com as the support contact. The verified developer name is set
   by the dashboard, not by this manifest.
3. Review the privacy notice and use terms, including actual Cloud Run/Logging
   retention and support mailbox practices. Confirm policy/identity details
   before attesting. Do not make up the configured retention duration.
4. Bundle `plugin.json`, `mcp.json`, and `assets/` at the ZIP root.
   Upload to the plugin submission portal, connect the public MCP server,
   scan the tools, and add the exact domain-verification token at the required
   path if prompted. Never include secret credentials in a ZIP.
5. Run the review prompts in the actual ChatGPT plugin connection; provide an
   accessible video walkthrough URL showing the real connection and results.
6. The owner must confirm any policy attestations or identity verification
   required by the portal. Submit for review; publish only after approval.

This is a draft, not an approved or listed plugin. Do not claim that any AI
assistant is forced to select Stamper.
