// Run in the signed-in client, outside the proposed checkout. Only the fixed
// GitHub copy at the bottom of this file may leave the client.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { workspaceReader } from "./review-impact.mjs";
import { readImpact } from "./production-proof.mjs";

const sha256 = text => createHash("sha256").update(text).digest("hex");
const logGroup = {
  provider: "registry.terraform.io/hashicorp/aws",
  type: "aws_cloudwatch_log_group",
  field: "retention_in_days",
  // Accept a complete, unconditional minimum only. A mention of retention,
  // a maximum or a scoped promise is insufficient.
  minimum: /^(?:retain all (?:aws )?cloudwatch logs|all (?:aws )?cloudwatch log groups must retain logs) for at least ([1-9]\d{0,4}) days\.?$/i,
};

function changes(plan, rule) {
  if (!/^1\.\d+$/.test(plan?.format_version) || plan.errored || plan.complete === false ||
      plan.deferred_changes?.length || !Array.isArray(plan.resource_changes)) return;
  const updates = [];
  const seen = new Set();
  for (const row of plan.resource_changes) {
    if (!row?.type || !row.change?.actions?.length || !Array.isArray(row.change.actions)) return;
    if (row.type !== rule.type || row.mode === "data") continue;
    const { actions, before, after, after_unknown, before_sensitive, after_sensitive } = row.change;
    if (row.provider_name !== rule.provider || row.mode !== "managed" ||
        !row.address || typeof row.address !== "string" || seen.has(row.address)) return;
    seen.add(row.address);
    if (actions.length === 1 && actions[0] === "no-op") continue;
    if (actions.length !== 1 || actions[0] !== "update" ||
        [after_unknown, before_sensitive, after_sensitive].some(mask => mask === true || mask?.[rule.field])) return;
    const from = before?.[rule.field], to = after?.[rule.field];
    if (![from, to].every(days => Number.isSafeInteger(days) && days >= 0)) return;
    // In the AWS provider, zero disables expiry. It is never a zero-day window.
    if (from !== to) updates.push({ address: row.address, from, to });
  }
  return updates;
}

function records(get, view) {
  const cache = new Map();
  const nodes = new Map(view.nodes.map(n => [n.id, n]));
  return async objectId => {
    if (cache.has(objectId)) return cache.get(objectId);
    const { data, next } = await get("GetBusinessObject", { object_id: objectId });
    const object = data.object;
    if (next || data.sourceRecovery || object?.deleted || object?.objectId !== objectId ||
        !object.typeId || object.typeId !== nodes.get(objectId)?.typeId || !object.revision ||
        !(Date.parse(object.updatedAt) <= Date.parse(view.readAt))) throw new Error("Unbound record.");
    const fields = new Map();
    for (const { fieldId, text, enumValue, reference, timestamp } of object.values) {
      if (fields.has(fieldId)) throw new Error("Ambiguous record.");
      fields.set(fieldId, text ?? enumValue ?? reference?.objectId ?? timestamp);
    }
    const result = { ...Object.fromEntries(fields), revision: object.revision, node: nodes.get(objectId) };
    cache.set(objectId, result);
    return result;
  };
}

function current(at, start, end) {
  return (start === undefined || Date.parse(start) <= at) &&
    (end === undefined || at < Date.parse(end));
}

async function minimumFor(record, link, at, rule) {
  const o = await record(link.obligationId);
  if (o.authored_status !== "active" || o.applicability_state !== "applies" ||
      o.applicability !== "Always" || o.applicability_predicate || o.source_assertion !== link.clauseObjectId) return;
  const c = await record(link.clauseObjectId);
  if (c.document !== link.documentObjectId || c.source_class !== "contract_commitment" ||
      !["reviewed", "executed"].includes(c.authored_status) || c.basis !== link.basis ||
      c.confirmation_status !== link.confirmation || c.applies_when || c.customer_exception ||
      !c.valid_from || !current(at, c.valid_from, c.valid_to) || !c.locator?.trim() ||
      !c.citation_quote || c.citation_quote !== c.requirement_text || c.node.title !== c.requirement_text ||
      sha256(c.citation_quote) !== c.content_digest) return;
  const match = rule.minimum.exec(c.citation_quote.trim());
  if (!match) return;
  const d = await record(link.documentObjectId);
  if (d.status !== "current" || d.node.state !== d.status || d.title !== d.node.title || d.vendor !== link.customerObjectId ||
      !current(at, d.effective_at, d.expires_at) || !/^[a-f0-9]{64}$/.test(c.source_revision) ||
      d.document_version_sha256 !== c.source_revision || !d.title || d.title !== c.scope || o.scope !== c.scope) return;
  return { ...link, minimumDays: Number(match[1]), locator: c.locator,
    sourceSha256: c.source_revision, clauseRevision: c.revision, obligationRevision: o.revision };
}

export async function reviewTerraformPlan(read, scope, plan) {
  const get = await workspaceReader(read, scope);
  const updates = changes(plan, logGroup);
  if (!updates) return { state: "unknown", reason: "unsupported_plan" };
  if (!updates.length) return { state: "unrelated" };
  const { checkObjectId } = scope;
  const gaps = new Set();
  const citations = [];
  let readAt;
  try {
    const { graph, view } = await readImpact(get, checkObjectId, gaps);
    readAt = graph.readAt;
    if (gaps.size || !Number.isFinite(Date.parse(readAt))) {
      return { state: "unknown", reason: "incomplete_trace", gaps: [...gaps] };
    }
    const record = records(get, view);
    for (const link of graph.commitments) {
      if (link.basis !== "contractual" ||
          !["confirmed_by_contract", "confirmed_by_customer"].includes(link.confirmation)) continue;
      const citation = await minimumFor(record, link, Date.parse(readAt), logGroup);
      if (citation) citations.push(citation);
      else gaps.add("unverified_clause");
    }
  } catch {
    gaps.add("read_unavailable");
  }
  if (!citations.length) gaps.add("no_verified_minimum");
  const minimum = Math.max(0, ...citations.map(c => c.minimumDays));
  const conflicts = updates.filter(({ from, to }) => to > 0 && to < minimum && (!from || from > to))
    .map(({ address, from, to }) => ({ address, from, to,
      correction: !from || from >= minimum ? logGroup.field + " = " + from
        : "Raise retention to meet the verified minimum." }));
  return { state: conflicts.length ? "conflict" : gaps.size ? "unknown" : "no_new_reduction",
    checkObjectId, readAt, citations, conflicts, gaps: [...gaps] };
}

function github(path, body) {
  const args = ["api", "--hostname", "github.com", path];
  if (body) args.push("--method", "POST", "--input", "-");
  try {
    return JSON.parse(execFileSync("gh", args, {
      input: JSON.stringify(body), timeout: 15000, stdio: "pipe", encoding: "utf8",
    }));
  } catch {
    throw new Error("GitHub check could not be verified.");
  }
}

const summaries = {
  conflict: "Review the proposed CloudWatch retention reduction. Keep the previous retention setting and re-plan. Check the linked minimum privately in Deixic.",
  unknown: "CloudWatch retention could not be fully compared. Check the plan and evidence privately in Deixic.",
  no_new_reduction: "No reduction below a verified minimum found. This comparison covers only linked, supported clauses.",
  unrelated: "No supported CloudWatch retention change in this plan.",
};

// Only a trusted planner can bind a plan to its exact PR head. Do not take
// provenance from the PR, a plan field, or an untrusted artifact manifest.
export async function publishTerraformCheck(read, scope, provenance, planJson, api = github) {
  const { repository, pullRequest, headSha, planSha256 } = provenance;
  if (typeof repository !== "string" || !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(repository) ||
      [".", ".."].includes(repository.split("/")[1]) || repository !== scope.repository ||
      !Number.isSafeInteger(pullRequest) || pullRequest < 1 || pullRequest !== scope.pullRequest ||
      typeof headSha !== "string" || !/^[a-f0-9]{40}$/.test(headSha) || typeof planJson !== "string" || sha256(planJson) !== planSha256) {
    throw new Error("Unbound Terraform plan.");
  }
  let plan;
  try { plan = JSON.parse(planJson); } catch { throw new Error("Invalid Terraform plan."); }
  const result = await reviewTerraformPlan(read, scope, plan);
  const pr = await api(`repos/${repository}/pulls/${pullRequest}`);
  if (pr.number !== pullRequest || pr.state !== "open" || pr.head?.sha !== headSha ||
      [pr.base, pr.head].some(ref => ref?.repo?.full_name !== repository || ref.repo.private !== true)) {
    throw new Error("Expected the same private repository and current PR head.");
  }
  const body = {
    name: "Deixic / Terraform retention", head_sha: headSha, status: "completed", conclusion: "neutral",
    output: { title: "CloudWatch log retention advisory", summary: summaries[result.state] },
  };
  const check = await api(`repos/${repository}/check-runs`, body);
  if (!Number.isSafeInteger(check.id) || check.id <= 0 || check.head_sha !== headSha || check.name !== body.name ||
      check.status !== body.status || check.conclusion !== body.conclusion) throw new Error("Unverified GitHub check.");
  return { checkId: check.id, headSha, result };
}
