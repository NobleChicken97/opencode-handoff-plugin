# End-to-end verification

The unit tests cover the injection policy with a fake plugin context. These
steps exercise the real OpenCode server. Run them from a scratch copy so the
handoff in your working project is not overwritten.

1. Create a throwaway project and install the plugin locally:

   ```sh
   mkdir -p /tmp/handoff-e2e/.opencode/handoff
   cd /tmp/handoff-e2e
   # link or copy the built package into .opencode/plugins or add it to opencode.json
   ```

2. First session, no handoff file yet:

   ```sh
   opencode run --standalone --auto "Quote the first line of the PROJECT HANDOFF block. If there is none, reply NONE."
   ```

   Expected: `NONE`.

3. Write a handoff (in the TUI, or by calling the plugin command). Headless
   `opencode run "/handoff"` does **not** reliably dispatch plugin-registered
   slash commands — the model may just improvise a file — so use the TUI to
   verify the real command:

   ```sh
   cat .opencode/handoff/CURRENT.md
   ```

   Expected: the file exists with the State / Next steps / Open questions /
   Last verified / Do not sections.

4. New session in the same project:

   ```sh
   opencode run --standalone --auto "Quote the first line of the PROJECT HANDOFF block."
   ```

   Expected: `# Handoff`.

5. Isolation: run step 4's prompt in a different project.

   Expected: `NONE`.

6. Subagent: in the project, ask the parent to spawn a subagent that reads the
   handoff. Expected: the subagent also sees it (each session gets its own
   injection).
