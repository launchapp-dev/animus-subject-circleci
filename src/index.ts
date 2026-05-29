import { definePlugin, PluginKind, type Subject, type SubjectBackend, type SubjectCreateRequest, type SubjectListParams, type SubjectPatch, type SubjectStatus } from "@launchapp-dev/animus-plugin-sdk";

const NAME = "animus-subject-circleci";
const VERSION = "0.1.0";
const SUBJECT_KIND = "circleci.pipeline";

interface Config {
  apiBaseUrl: string;
  appBaseUrl: string;
  token: string;
  projectSlug: string;
  branch?: string;
  query?: string;
  usePipelineRun: boolean;
  pipelineDefinitionId?: string;
}

interface CircleActor {
  login?: string;
  name?: string;
  avatar_url?: string;
}

interface CircleTrigger {
  type?: string;
  received_at?: string;
  actor?: CircleActor;
}

interface CircleVcs {
  provider_name?: string;
  origin_repository_url?: string;
  target_repository_url?: string;
  revision?: string;
  branch?: string;
  tag?: string;
  commit?: Record<string, unknown>;
}

interface CirclePipelineError {
  type?: string;
  message?: string;
}

interface CirclePipeline {
  id: string;
  number?: number;
  state?: string;
  project_slug?: string;
  created_at?: string;
  updated_at?: string;
  trigger?: CircleTrigger;
  vcs?: CircleVcs;
  errors?: CirclePipelineError[];
}

interface CircleWorkflow {
  id: string;
  name?: string;
  status?: string;
  pipeline_id?: string;
  pipeline_number?: number;
  project_slug?: string;
  tag?: string;
  started_by?: string;
  canceled_by?: string;
  errored_by?: string;
  created_at?: string;
  stopped_at?: string | null;
}

interface Paginated<T> {
  items: T[];
  next_page_token?: string | null;
}

interface PipelineDetails {
  pipeline: CirclePipeline;
  workflows: CircleWorkflow[];
}

function optionalEnv(name: string): string | undefined {
  const raw = process.env[name]?.trim();
  return raw === "" ? undefined : raw;
}

function normalizeApiBaseUrl(raw?: string): string {
  const value = (raw ?? "https://circleci.com/api/v2").replace(/\/+$/, "");
  return /\/api\/v2$/i.test(value) ? value : `${value}/api/v2`;
}

function normalizeAppBaseUrl(raw?: string): string {
  return (raw ?? "https://app.circleci.com").replace(/\/+$/, "");
}

function booleanEnv(name: string): boolean {
  const value = optionalEnv(name)?.toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

function readConfig(): Config {
  const token = optionalEnv("CIRCLECI_TOKEN");
  const projectSlug = optionalEnv("CIRCLECI_PROJECT_SLUG");
  if (!token) throw new Error("CIRCLECI_TOKEN is required");
  if (!projectSlug) throw new Error("CIRCLECI_PROJECT_SLUG is required");
  return {
    apiBaseUrl: normalizeApiBaseUrl(optionalEnv("CIRCLECI_BASE_URL")),
    appBaseUrl: normalizeAppBaseUrl(optionalEnv("CIRCLECI_APP_URL")),
    token,
    projectSlug,
    branch: optionalEnv("CIRCLECI_BRANCH"),
    query: optionalEnv("CIRCLECI_QUERY"),
    usePipelineRun: booleanEnv("CIRCLECI_USE_PIPELINE_RUN"),
    pipelineDefinitionId: optionalEnv("CIRCLECI_PIPELINE_DEFINITION_ID"),
  };
}

function encodeSegment(value: string | number): string {
  return encodeURIComponent(String(value));
}

function projectPath(config: Config): string {
  return `/project/${encodeSegment(config.projectSlug)}`;
}

function pipelineId(id: string): string {
  return `${SUBJECT_KIND}:${id}`;
}

function parsePipelineId(id: string): string {
  const raw = id.startsWith(`${SUBJECT_KIND}:`) ? id.slice(`${SUBJECT_KIND}:`.length) : id;
  if (/^[A-Za-z0-9._:-]+$/.test(raw)) return raw;
  throw new Error(`expected id '${SUBJECT_KIND}:<pipeline-id-or-number>', got '${id}'`);
}

function toIso(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
}

function compact(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringValue(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function branchFromRequest(config: Config, custom: Record<string, unknown>): string | undefined {
  return stringValue(custom.branch) ?? config.branch;
}

function legacyCreatePayload(config: Config, params: SubjectCreateRequest): Record<string, unknown> {
  const custom = params.custom ?? {};
  return compact({
    branch: branchFromRequest(config, custom),
    tag: stringValue(custom.tag),
    parameters: objectValue(custom.parameters),
  });
}

function pipelineRunPayload(config: Config, params: SubjectCreateRequest): Record<string, unknown> {
  const custom = params.custom ?? {};
  return compact({
    definition_id: stringValue(custom.definition_id) ?? config.pipelineDefinitionId,
    config: objectValue(custom.config) ?? compact({ branch: branchFromRequest(config, custom), tag: stringValue(custom.tag) }),
    checkout: objectValue(custom.checkout),
    parameters: objectValue(custom.parameters),
  });
}

function listParams(config: Config, params: SubjectListParams): Record<string, string | undefined> {
  return {
    branch: config.branch,
    "page-token": params.cursor,
  };
}

function workflowStatus(workflows: CircleWorkflow[]): string | undefined {
  const statuses = workflows.map((workflow) => workflow.status?.toLowerCase()).filter((status): status is string => Boolean(status));
  if (statuses.some((status) => ["running", "failing"].includes(status))) return "running";
  if (statuses.some((status) => ["on_hold", "blocked"].includes(status))) return "on_hold";
  if (statuses.some((status) => ["failed", "error", "canceled", "cancelled", "unauthorized"].includes(status))) return "failed";
  if (statuses.length > 0 && statuses.every((status) => status === "success")) return "success";
  if (statuses.some((status) => ["not_run", "queued"].includes(status))) return "not_run";
  return statuses[0];
}

function statusFromPipeline(pipeline: CirclePipeline, workflows: CircleWorkflow[] = []): SubjectStatus {
  const workflowState = workflowStatus(workflows);
  const state = (workflowState ?? pipeline.state ?? "").toLowerCase();
  if (pipeline.errors && pipeline.errors.length > 0) return "cancelled";
  if (["running", "failing"].includes(state)) return "in-progress";
  if (["on_hold", "blocked"].includes(state)) return "blocked";
  if (["success", "successful"].includes(state)) return "done";
  if (["failed", "error", "errored", "canceled", "cancelled", "unauthorized"].includes(state)) return "cancelled";
  if (["created", "pending", "queued", "not_run", "setup-pending", "setup_pending"].includes(state)) return "ready";
  return pipeline.updated_at ? "done" : "ready";
}

function priorityFromPipeline(pipeline: CirclePipeline, workflows: CircleWorkflow[] = []): number | undefined {
  const status = statusFromPipeline(pipeline, workflows);
  if (status === "blocked" || status === "cancelled") return 1;
  if (status === "in-progress") return 3;
  if (status === "done") return 5;
  return undefined;
}

function labelsFromPipeline(config: Config, pipeline: CirclePipeline, workflows: CircleWorkflow[] = []): string[] {
  const labels = new Set<string>();
  const slugParts = (pipeline.project_slug ?? config.projectSlug).split("/");
  for (const part of slugParts) if (part) labels.add(part);
  for (const value of [
    pipeline.state,
    pipeline.vcs?.provider_name,
    pipeline.vcs?.branch,
    pipeline.vcs?.tag,
    pipeline.trigger?.type,
    pipeline.trigger?.actor?.login,
    pipeline.trigger?.actor?.name,
    ...workflows.flatMap((workflow) => [workflow.name, workflow.status]),
  ]) {
    if (value) labels.add(String(value));
  }
  return [...labels];
}

function assigneeFromPipeline(pipeline: CirclePipeline): string | undefined {
  return pipeline.trigger?.actor?.login ?? pipeline.trigger?.actor?.name;
}

function providerForWeb(slugPart: string): string {
  if (slugPart === "gh") return "github";
  if (slugPart === "bb") return "bitbucket";
  return slugPart;
}

function subjectUrl(config: Config, pipeline: CirclePipeline): string {
  const slug = pipeline.project_slug ?? config.projectSlug;
  const parts = slug.split("/");
  if (pipeline.number !== undefined && parts.length >= 3) {
    const [provider, org, repo] = parts;
    if (provider && org && repo) return `${config.appBaseUrl}/pipelines/${providerForWeb(provider)}/${encodeSegment(org)}/${encodeSegment(repo)}/${encodeSegment(pipeline.number)}`;
  }
  return `${config.appBaseUrl}/pipelines/${encodeSegment(slug)}`;
}

function latestWorkflowTime(workflows: CircleWorkflow[]): string | undefined {
  const times = workflows.flatMap((workflow) => [toIso(workflow.stopped_at), toIso(workflow.created_at)]).filter((value): value is string => Boolean(value));
  return times.sort().at(-1);
}

function firstError(pipeline: CirclePipeline): string | undefined {
  const error = pipeline.errors?.find((item) => item.message);
  return error?.message;
}

function subjectFromPipeline(config: Config, pipeline: CirclePipeline, workflows: CircleWorkflow[] = []): Subject {
  const created = toIso(pipeline.created_at) ?? toIso(pipeline.trigger?.received_at) ?? new Date().toISOString();
  const updated = latestWorkflowTime(workflows) ?? toIso(pipeline.updated_at) ?? created;
  const branch = pipeline.vcs?.branch ?? pipeline.vcs?.tag;
  const revision = pipeline.vcs?.revision ? pipeline.vcs.revision.slice(0, 12) : undefined;
  const number = pipeline.number === undefined ? pipeline.id.slice(0, 8) : `#${pipeline.number}`;
  const description = firstError(pipeline) ?? ([branch, revision].filter(Boolean).join(" @ ") || undefined);
  return {
    id: pipelineId(pipeline.id),
    kind: SUBJECT_KIND,
    title: `Pipeline ${number}${branch ? ` ${branch}` : ""}`,
    description,
    status: statusFromPipeline(pipeline, workflows),
    created_at: created,
    updated_at: updated,
    labels: labelsFromPipeline(config, pipeline, workflows),
    assignee: assigneeFromPipeline(pipeline),
    url: subjectUrl(config, pipeline),
    native_status: workflowStatus(workflows) ?? pipeline.state,
    priority: priorityFromPipeline(pipeline, workflows),
    custom: {
      circleci_id: pipeline.id,
      number: pipeline.number,
      state: pipeline.state,
      project_slug: pipeline.project_slug,
      trigger: pipeline.trigger,
      vcs: pipeline.vcs,
      errors: pipeline.errors,
      workflows,
    },
  };
}

function matchesFilters(config: Config, pipeline: CirclePipeline, workflows: CircleWorkflow[], params: SubjectListParams): boolean {
  const subject = subjectFromPipeline(config, pipeline, workflows);
  if (config.query) {
    const needle = config.query.toLowerCase();
    const haystack = `${subject.title} ${subject.description ?? ""} ${(subject.labels ?? []).join(" ")}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  if (params.status && params.status.length > 0 && !params.status.includes(subject.status)) return false;
  if (params.assignee && params.assignee.length > 0 && (!subject.assignee || !params.assignee.includes(subject.assignee))) return false;
  const labels = new Set(subject.labels ?? []);
  if (params.labels_all && !params.labels_all.every((label) => labels.has(label))) return false;
  if (params.labels_any && params.labels_any.length > 0 && !params.labels_any.some((label) => labels.has(label))) return false;
  if (params.updated_since && new Date(subject.updated_at) < new Date(params.updated_since)) return false;
  return true;
}

function nextCursor<T>(response: Paginated<T>): string | null {
  return response.next_page_token ?? null;
}

function activeWorkflowIds(workflows: CircleWorkflow[]): string[] {
  return workflows
    .filter((workflow) => ["running", "failing", "on_hold", "not_run", "queued"].includes((workflow.status ?? "").toLowerCase()))
    .map((workflow) => workflow.id);
}

function wantsCancel(patch: SubjectPatch): boolean {
  return patch.status === "cancelled" || patch.custom?.cancel === true;
}

function wantsRerun(patch: SubjectPatch): boolean {
  return patch.custom?.rerun === true;
}

function rerunPayload(custom: Record<string, unknown> | undefined): Record<string, unknown> {
  const source = custom ?? {};
  return compact({
    enable_ssh: booleanValue(source.enable_ssh),
    from_failed: booleanValue(source.from_failed),
    jobs: Array.isArray(source.jobs) ? source.jobs : undefined,
    sparse_tree: booleanValue(source.sparse_tree),
  });
}

class CircleciClient {
  constructor(private readonly config: Config) {}

  async request<T>(path: string, init: RequestInit = {}, params: Record<string, string | undefined> = {}): Promise<T> {
    const url = new URL(`${this.config.apiBaseUrl}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
    const headers = new Headers(init.headers);
    headers.set("Circle-Token", this.config.token);
    headers.set("Accept", "application/json");
    if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const response = await fetch(url, { ...init, headers });
    const text = await response.text();
    if (!response.ok) throw new Error(`CircleCI API ${response.status} ${response.statusText}: ${text.slice(0, 500)}`);
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  async list(params: SubjectListParams): Promise<Paginated<CirclePipeline>> {
    return this.request<Paginated<CirclePipeline>>(`${projectPath(this.config)}/pipeline`, {}, listParams(this.config, params));
  }

  async getPipeline(idOrNumber: string): Promise<CirclePipeline> {
    if (/^\d+$/.test(idOrNumber)) return this.request<CirclePipeline>(`${projectPath(this.config)}/pipeline/${encodeSegment(idOrNumber)}`);
    return this.request<CirclePipeline>(`/pipeline/${encodeSegment(idOrNumber)}`);
  }

  async listWorkflows(pipelineId: string): Promise<CircleWorkflow[]> {
    const workflows: CircleWorkflow[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.request<Paginated<CircleWorkflow>>(`/pipeline/${encodeSegment(pipelineId)}/workflow`, {}, { "page-token": cursor });
      workflows.push(...page.items);
      cursor = page.next_page_token ?? undefined;
    } while (cursor);
    return workflows;
  }

  async details(idOrNumber: string): Promise<PipelineDetails> {
    const pipeline = await this.getPipeline(idOrNumber);
    const workflows = await this.listWorkflows(pipeline.id);
    return { pipeline, workflows };
  }

  async create(params: SubjectCreateRequest): Promise<PipelineDetails> {
    const custom = params.custom ?? {};
    const usePipelineRun = booleanValue(custom.use_pipeline_run) ?? this.config.usePipelineRun;
    const path = usePipelineRun ? `${projectPath(this.config)}/pipeline/run` : `${projectPath(this.config)}/pipeline`;
    const body = usePipelineRun ? pipelineRunPayload(this.config, params) : legacyCreatePayload(this.config, params);
    const pipeline = await this.request<CirclePipeline>(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return { pipeline, workflows: [] };
  }

  async cancelWorkflow(id: string): Promise<void> {
    await this.request<Record<string, unknown>>(`/workflow/${encodeSegment(id)}/cancel`, { method: "POST" });
  }

  async rerunWorkflow(id: string, custom: Record<string, unknown> | undefined): Promise<void> {
    await this.request<Record<string, unknown>>(`/workflow/${encodeSegment(id)}/rerun`, {
      method: "POST",
      body: JSON.stringify(rerunPayload(custom)),
    });
  }

  async cancelPipeline(idOrNumber: string, workflowId?: string): Promise<PipelineDetails> {
    const details = await this.details(idOrNumber);
    const workflowIds = workflowId ? [workflowId] : activeWorkflowIds(details.workflows);
    for (const id of workflowIds) await this.cancelWorkflow(id);
    return this.details(details.pipeline.id);
  }

  async update(id: string, patch: SubjectPatch): Promise<PipelineDetails> {
    const pipelineIdOrNumber = parsePipelineId(id);
    if (wantsCancel(patch)) return this.cancelPipeline(pipelineIdOrNumber, stringValue(patch.custom?.workflow_id));
    if (wantsRerun(patch)) {
      const workflowId = stringValue(patch.custom?.workflow_id);
      if (!workflowId) throw new Error("custom.workflow_id is required when custom.rerun is true");
      await this.rerunWorkflow(workflowId, patch.custom);
      return this.details(pipelineIdOrNumber);
    }
    return this.details(pipelineIdOrNumber);
  }
}

function buildBackend(): SubjectBackend {
  let cached: { client: CircleciClient; config: Config } | null = null;
  const runtime = (): { client: CircleciClient; config: Config } => {
    if (!cached) {
      const config = readConfig();
      cached = { client: new CircleciClient(config), config };
    }
    return cached;
  };
  return {
    async list(params) {
      const { client, config } = runtime();
      const result = await client.list(params);
      const pipelines = result.items.filter((pipeline) => matchesFilters(config, pipeline, [], params));
      return {
        subjects: pipelines.map((pipeline) => subjectFromPipeline(config, pipeline)),
        next_cursor: nextCursor(result),
        fetched_at: new Date().toISOString(),
      };
    },
    async get(params) {
      const { client, config } = runtime();
      const details = await client.details(parsePipelineId(params.id));
      return subjectFromPipeline(config, details.pipeline, details.workflows);
    },
    async create(params) {
      const { client, config } = runtime();
      const details = await client.create(params);
      return subjectFromPipeline(config, details.pipeline, details.workflows);
    },
    async update(params) {
      const { client, config } = runtime();
      const details = await client.update(params.id, params.patch);
      return subjectFromPipeline(config, details.pipeline, details.workflows);
    },
    async status(params) {
      const { client, config } = runtime();
      const details = params.status === "cancelled" ? await client.cancelPipeline(parsePipelineId(params.id)) : await client.details(parsePipelineId(params.id));
      return subjectFromPipeline(config, details.pipeline, details.workflows);
    },
    schema() {
      return {
        kinds: [SUBJECT_KIND],
        status_values: ["ready", "in-progress", "blocked", "done", "cancelled"],
        supports_watch: false,
        supports_create: true,
        supports_pagination: true,
        native_status_values: ["created", "running", "on_hold", "success", "failed", "error", "canceled", "not_run"],
        status_dispatch_hints: [
          { native_status: "created", status: "ready" },
          { native_status: "running", status: "in-progress" },
          { native_status: "on_hold", status: "blocked" },
          { native_status: "success", status: "done" },
          { native_status: "failed", status: "cancelled" },
          { native_status: "canceled", status: "cancelled" },
        ],
        custom_fields: ["circleci_id", "number", "state", "project_slug", "trigger", "vcs", "errors", "workflows"],
      };
    },
    async health() {
      try {
        const { client } = runtime();
        await client.list({ limit: 1 });
        return { status: "healthy", uptime_ms: null, memory_usage_bytes: null, last_error: null };
      } catch (err) {
        return { status: "unhealthy", uptime_ms: null, memory_usage_bytes: null, last_error: String(err) };
      }
    },
  };
}

export { CircleciClient, activeWorkflowIds, assigneeFromPipeline, labelsFromPipeline, legacyCreatePayload, listParams, matchesFilters, nextCursor, normalizeApiBaseUrl, normalizeAppBaseUrl, parsePipelineId, pipelineRunPayload, priorityFromPipeline, statusFromPipeline, subjectFromPipeline, toIso };

const plugin = definePlugin({
  kind: PluginKind.SubjectBackend,
  name: NAME,
  version: VERSION,
  description: "CircleCI pipelines subject backend plugin for Animus",
  subject_kinds: [SUBJECT_KIND],
  env_required: [
    { name: "CIRCLECI_TOKEN", description: "CircleCI API token.", required: true, sensitive: true },
    { name: "CIRCLECI_PROJECT_SLUG", description: "CircleCI project slug such as gh/org/repo, github/org/repo, bb/org/repo, or circleci/org-id/project-id.", required: true },
    { name: "CIRCLECI_BASE_URL", description: "Optional CircleCI API v2 base URL. Defaults to https://circleci.com/api/v2.", required: false },
    { name: "CIRCLECI_APP_URL", description: "Optional CircleCI app base URL used for generated pipeline URLs.", required: false },
    { name: "CIRCLECI_BRANCH", description: "Optional branch filter for list calls and default branch for create calls.", required: false },
    { name: "CIRCLECI_QUERY", description: "Optional local text query applied to list calls.", required: false },
    { name: "CIRCLECI_USE_PIPELINE_RUN", description: "Set true to use the recommended /pipeline/run trigger endpoint instead of the legacy /pipeline endpoint.", required: false },
    { name: "CIRCLECI_PIPELINE_DEFINITION_ID", description: "Optional pipeline definition id used with the /pipeline/run trigger endpoint.", required: false },
  ],
  impl: buildBackend(),
});

function isDirectRun(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("index.cjs") || entry.endsWith("index.js") || entry.endsWith(NAME);
}

if (isDirectRun()) {
  plugin.run().catch((err) => {
    process.stderr.write(`[${NAME}] fatal: ${String(err)}\n`);
    process.exit(1);
  });
}
