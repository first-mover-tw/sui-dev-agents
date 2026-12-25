---
name: init
description: Initialize new SUI Move project with proper structure
---

# Initialize SUI Move Project

When invoked, follow these steps:

1. **Ask for project details**:
   - Project name (required)
   - Brief description (optional)
   - Target directory (default: current directory)

2. **Create project structure**:
   - **Wallet check first**: run `echo n | sui client active-address`. If it fails, stop and ask the user to run `sui client` in their own terminal. Do not run any `sui client` or `sui move` command before that: without a config they create a wallet and print the recovery phrase into this conversation

   ```bash
   sui move new <project-name>
   cd <project-name>
   ```

3. **Enhance Move.toml**:
   - Add description if provided
   - Set edition = "2024" (`2024.beta` is the older spelling)
   - Leave `[dependencies]` free of `Sui` / `MoveStdlib` (implicit framework dependencies; `sui move new` on 1.85.2 generates an empty `[dependencies]`)
   - Leave out `[addresses]`: the package `name` is the named address the modules use (`module <name>::...`), and `sui move new` no longer generates the section

4. **Create additional structure**:
   ```
   tests/          # Integration tests
   scripts/        # Deployment scripts
   docs/           # Documentation
   .gitignore      # Ignore build artifacts
   ```

5. **Generate template files**:
   - `sources/<project_name>.move` with basic module structure
   - `tests/<project_name>_tests.move` with test scaffold
   - `README.md` with project overview

6. **Initialize git** (if not in a git repo):
   ```bash
   git init
   git add .
   git commit -m "Initial SUI Move project setup"
   ```

7. **Verify setup**:
   - Run `sui move build`
   - Confirm successful compilation

8. **Output summary**:
   - Project location
   - Next steps (write modules, run tests, etc.)
   - Available commands (build, test, deploy)
