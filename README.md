# animus-subject-circleci

CircleCI pipeline subject backend for Animus.

## Install

```bash
animus plugin install launchapp-dev/animus-subject-circleci --signature-policy strict
```

## Configuration

Required environment:

- `CIRCLECI_TOKEN`
- `CIRCLECI_PROJECT_SLUG`, for example `gh/org/repo`

Optional environment:

- `CIRCLECI_BASE_URL` defaults to `https://circleci.com/api/v2`.
- `CIRCLECI_APP_URL` defaults to `https://app.circleci.com`.
- `CIRCLECI_BRANCH` filters list calls and is the default branch for create calls.
- `CIRCLECI_QUERY` applies a local text query to list calls.
- `CIRCLECI_USE_PIPELINE_RUN=true` uses CircleCI's recommended `/pipeline/run`
  trigger endpoint instead of the legacy trigger endpoint.
- `CIRCLECI_PIPELINE_DEFINITION_ID` supplies the pipeline definition id for
  `/pipeline/run` requests.

## Subject Kind

This plugin serves `circleci.pipeline` subjects. Subject ids are shaped as:

```text
circleci.pipeline:5034460f-c7c4-4c43-9457-de07e2029e7b
```

The plugin lists, reads, triggers, and cancels CircleCI pipelines by operating
on their workflows. Pipeline trigger, VCS, workflow, error, parameter, and
project metadata is preserved in `custom`.
