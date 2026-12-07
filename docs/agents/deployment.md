# Deployment and show safety

- Follow the deployment's normal guarded deployment job, including its party
  mode/armed-state checks and any required operator approval. Deployment leaves
  output disarmed. Verify the deployed revision and health; do not arm outputs
  just to test a documentation change.
- A push to main calls the deployment's rollout hook when the secret
  `ROLLOUT_HOOK_URL` of the environment `rollout` (main only) is set
  (`.github/workflows/rollout.yml`), so the pin follows a
  merge without a hand edit. The address is a credential: the step prints the
  status code and curl's exit status only, and nothing else of the hook belongs in
  this repository.
- Do not restore retired integrations.
- Upstream is no longer tracked: do not review or
  port upstream changes.
