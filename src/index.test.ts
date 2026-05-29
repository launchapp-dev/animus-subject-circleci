import { describe, expect, it } from "vitest";
import { activeWorkflowIds, assigneeFromPipeline, labelsFromPipeline, legacyCreatePayload, listParams, matchesFilters, nextCursor, normalizeApiBaseUrl, normalizeAppBaseUrl, parsePipelineId, pipelineRunPayload, priorityFromPipeline, statusFromPipeline, subjectFromPipeline, toIso } from "./index.js";

const config = {
  apiBaseUrl: "https://circleci.com/api/v2",
  appBaseUrl: "https://app.circleci.com",
  token: "token",
  projectSlug: "gh/launchapp-dev/animus",
  branch: "main",
  query: "main",
  usePipelineRun: false,
  pipelineDefinitionId: "definition-1",
};

const pipeline = {
  id: "5034460f-c7c4-4c43-9457-de07e2029e7b",
  number: 25,
  state: "created",
  project_slug: "gh/launchapp-dev/animus",
  created_at: "2026-01-01T00:00:00Z",
  trigger: {
    type: "api",
    received_at: "2026-01-01T00:00:00Z",
    actor: { login: "sam" },
  },
  vcs: {
    provider_name: "GitHub",
    origin_repository_url: "https://github.com/launchapp-dev/animus",
    revision: "abcdef1234567890",
    branch: "main",
  },
  errors: [],
};

const workflows = [
  {
    id: "497f6eca-6276-4993-bfeb-53cbbbba6f08",
    name: "build-and-test",
    status: "running",
    pipeline_id: pipeline.id,
    pipeline_number: 25,
    project_slug: "gh/launchapp-dev/animus",
    created_at: "2026-01-01T00:01:00Z",
    stopped_at: null,
  },
];

describe("CircleCI pipeline subject mapping", () => {
  it("normalizes URLs and parses ids", () => {
    expect(normalizeApiBaseUrl()).toBe("https://circleci.com/api/v2");
    expect(normalizeApiBaseUrl("https://circleci.test")).toBe("https://circleci.test/api/v2");
    expect(normalizeApiBaseUrl("https://circleci.test/api/v2/")).toBe("https://circleci.test/api/v2");
    expect(normalizeAppBaseUrl("https://app.circleci.test/")).toBe("https://app.circleci.test");
    expect(parsePipelineId("circleci.pipeline:5034460f-c7c4-4c43-9457-de07e2029e7b")).toBe("5034460f-c7c4-4c43-9457-de07e2029e7b");
    expect(parsePipelineId("25")).toBe("25");
    expect(() => parsePipelineId("circleci.pipeline:bad/id")).toThrow(/expected id/);
  });

  it("maps statuses, labels, assignee, and priority", () => {
    expect(statusFromPipeline(pipeline, workflows)).toBe("in-progress");
    expect(statusFromPipeline(pipeline, [{ ...workflows[0]!, status: "on_hold" }])).toBe("blocked");
    expect(statusFromPipeline(pipeline, [{ ...workflows[0]!, status: "success", stopped_at: "2026-01-01T00:03:00Z" }])).toBe("done");
    expect(statusFromPipeline({ ...pipeline, errors: [{ message: "Config error" }] }, [])).toBe("cancelled");
    expect(labelsFromPipeline(config, pipeline, workflows)).toEqual(["gh", "launchapp-dev", "animus", "created", "GitHub", "main", "api", "sam", "build-and-test", "running"]);
    expect(assigneeFromPipeline(pipeline)).toBe("sam");
    expect(priorityFromPipeline(pipeline, workflows)).toBe(3);
    expect(activeWorkflowIds(workflows)).toEqual(["497f6eca-6276-4993-bfeb-53cbbbba6f08"]);
  });

  it("builds list and create payloads", () => {
    expect(listParams(config, { cursor: "next" })).toEqual({ branch: "main", "page-token": "next" });
    expect(legacyCreatePayload(config, {
      kind: "circleci.pipeline",
      title: "Trigger release",
      custom: {
        branch: "release",
        parameters: { deploy_prod: true },
      },
    })).toEqual({
      branch: "release",
      parameters: { deploy_prod: true },
    });
    expect(pipelineRunPayload(config, {
      kind: "circleci.pipeline",
      title: "Trigger release",
      custom: {
        tag: "v0.1.0",
        parameters: { deploy_prod: true },
      },
    })).toEqual({
      definition_id: "definition-1",
      config: { branch: "main", tag: "v0.1.0" },
      parameters: { deploy_prod: true },
    });
  });

  it("applies filters, dates, and pagination", () => {
    expect(toIso("2026-01-01T00:00:00Z")).toBe("2026-01-01T00:00:00.000Z");
    expect(matchesFilters(config, pipeline, workflows, { labels_all: ["build-and-test"], assignee: ["sam"] })).toBe(true);
    expect(matchesFilters(config, pipeline, workflows, { labels_all: ["deploy"] })).toBe(false);
    expect(matchesFilters(config, pipeline, workflows, { status: ["ready"] })).toBe(false);
    expect(matchesFilters(config, pipeline, workflows, { updated_since: "2026-02-01T00:00:00.000Z" })).toBe(false);
    expect(nextCursor({ items: [pipeline], next_page_token: "next" })).toBe("next");
    expect(nextCursor({ items: [pipeline] })).toBeNull();
  });

  it("emits required Animus subject fields", () => {
    expect(subjectFromPipeline(config, pipeline, workflows)).toMatchObject({
      id: "circleci.pipeline:5034460f-c7c4-4c43-9457-de07e2029e7b",
      kind: "circleci.pipeline",
      title: "Pipeline #25 main",
      description: "main @ abcdef123456",
      assignee: "sam",
      native_status: "running",
      status: "in-progress",
      priority: 3,
      labels: ["gh", "launchapp-dev", "animus", "created", "GitHub", "main", "api", "sam", "build-and-test", "running"],
      url: "https://app.circleci.com/pipelines/github/launchapp-dev/animus/25",
    });
  });
});
