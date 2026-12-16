// Each owner supplies one observation. Never turn a shared control or a
// source commit into an assurance verdict about the company.
import { reviewImpactInWorkspace, workspaceReader } from "./review-impact.mjs";

const id = value => typeof value === "string" && value.trim().length > 0;
const key = (...parts) => JSON.stringify(parts);

function impact(view, checkObjectId, gaps) {
  const { start, nodes = [], edges = [], sources = [], readAt } = view;
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (start?.id !== checkObjectId || start.kind !== "check" || byId.get(checkObjectId)?.kind !== "check" ||
      byId.size !== nodes.length || nodes.some(node => !id(node.id))) throw new Error("Unbound impact view.");
  if (view.partial || view.partialReasons?.length || !readAt ||
      ["records", "receipts", "trust_center"].some(kind => !sources.some(s => s.kind === kind && s.state === "read"))) {
    gaps.add("partial_impact_view");
  }

  const outgoing = new Map();
  for (const { sourceId, kind, targetId } of edges) {
    const index = key(sourceId, kind);
    if (!outgoing.has(index)) outgoing.set(index, new Set());
    outgoing.get(index).add(targetId);
  }
  const targets = (from, relation, kind) =>
    [...(outgoing.get(key(from, relation)) ?? [])].filter(to => byId.get(to)?.kind === kind);
  const linked = (from, relation, to, kind) =>
    byId.get(to)?.kind === kind && outgoing.get(key(from, relation))?.has(to);
  const controls = targets(checkObjectId, "tests", "control");
  const paths = [];
  for (const controlId of controls) {
    for (const objectiveId of targets(controlId, "maps_to", "objective")) {
      for (const obligationId of targets(objectiveId, "derived_from", "obligation")) {
        paths.push({ controlId, objectiveId, obligationId });
      }
    }
  }
  if (!paths.length) gaps.add("no_linked_obligations");
  const reached = new Set(paths.map(p => p.obligationId));
  const commitments = [];
  for (const { customerObjectId, obligations = [] } of view.customers ?? []) {
    for (const row of obligations) {
      const { obligationObjectId, clauseObjectId, documentObjectId, basis, checkedAt, verdict, gap } = row;
      if (!reached.has(obligationObjectId) || !linked(obligationObjectId, "derived_from", clauseObjectId, "clause") ||
          !linked(clauseObjectId, "cited_in", documentObjectId, "document") ||
          !linked(documentObjectId, "committed_to", customerObjectId, "customer")) {
        gaps.add("unbound_customer_path");
        continue;
      }
      commitments.push({ customerObjectId, obligationId: obligationObjectId, clauseObjectId, documentObjectId,
        basis, confirmation: byId.get(clauseObjectId).state, checkedAt, verdict, gap });
    }
  }
  if (!commitments.length) gaps.add("no_linked_customer_clauses");
  const publications = [];
  for (const { itemId, publicationId, publicationState, sourceObjectId, status } of view.trustClaims ?? []) {
    if (id(itemId) && id(publicationId) && reached.has(sourceObjectId) &&
        linked(sourceObjectId, "published_as", "trust-claim:" + itemId, "trust_claim")) {
      publications.push({ itemId, publicationId, publicationState, obligationId: sourceObjectId, status });
    } else gaps.add("unbound_trust_claim");
  }
  const verdicts = targets(checkObjectId, "assessed_by", "verdict");
  const receipt = verdicts.length === 1 ? byId.get(verdicts[0]) : undefined;
  const bound = id(receipt?.state) && receipt.observedAt && key(receipt.observedAt) === key(start.observedAt) &&
    receipt.state === start.state;
  if (!bound) gaps.add("missing_or_inconsistent_test_receipt");
  return { checkObjectId, readAt, controls, paths, commitments, publications,
    receipt: bound ? { id: receipt.id, state: receipt.state, observedAt: receipt.observedAt } : null,
    sources: sources.map(({ kind, state, readAt, newestObservedAt }) => ({ kind, state, readAt, newestObservedAt })) };
}

// A library rule can have current test-to-control mappings without owning
// an assessment receipt. Never treat a changed or broken receipt as that case.
async function mappedRule(get, view, data) {
  const { record, verification } = data;
  const { typeId, schemaRevision, objectId, values = [] } = record;
  const node = view.nodes.find(n => n.id === objectId);
  const field = name => values.filter(v => v.fieldId === name);
  const rules = field("external_test_id");
  const lifecycle = field("library_lifecycle");
  if (!id(typeId) || !id(schemaRevision) || verification.receiptId ||
      [view.start, node].some(n => n.typeId !== typeId || n.state || n.observedAt) ||
      view.edges?.some(e => e.sourceId === objectId && e.kind === "assessed_by") ||
      lifecycle.length !== 1 || lifecycle[0].enumValue !== "active" ||
      rules.length !== 1 || !id(rules[0].text)) throw new Error("Unbound rule.");
  const page = await get("GetBusinessObjectType", { type_id: typeId, revision: schemaRevision });
  const type = page.data.definition;
  if (page.next || type?.typeId !== typeId || type.revision !== schemaRevision ||
      type.blueprintSource?.blueprintId !== "compliance-records" ||
      type.blueprintSource.sourceTypeId !== "rule_definition") throw new Error("Unbound rule type.");
  return rules[0].text;
}

async function answerLinks(get, answers, graph, view, gaps) {
  const citations = new Map();
  for (const { questionId, facts, options } of answers.candidates) {
    const cite = (links, location) => {
      for (const fact of new Set(links.map(link => link.fact))) {
        if (!citations.has(fact)) citations.set(fact, []);
        citations.get(fact).push(location);
      }
    };
    cite(facts, { questionId });
    for (const option of options) {
      if (option.selected) cite(option.facts, { questionId, optionIndex: option.index });
    }
  }
  if (!citations.size) {
    gaps.add("no_cited_answer_facts");
    return graph.receipt ? { sharedControls: [] } : {};
  }
  const { data, next } = await get("GetControlTestDetail", { test_object_id: graph.checkObjectId, resource_limit: 1 });
  if (next || data.record?.objectId !== graph.checkObjectId || data.verification?.testObjectId !== graph.checkObjectId ||
      (graph.receipt && data.verification.receiptId !== graph.receipt.id)) throw new Error("Test receipt changed.");
  if (data.updating || data.unavailableSources?.length || data.verification.stale) gaps.add("test_data_incomplete");
  let ruleId;
  if (!graph.receipt) {
    if (answers.updating || gaps.has("partial_impact_view") || gaps.has("test_data_incomplete")) {
      throw new Error("Incomplete rule mappings.");
    }
    ruleId = await mappedRule(get, view, data);
    gaps.add("rule_mapping_without_receipt");
  }
  const controlKeys = new Map(view.nodes.filter(n => n.kind === "control").map(n => [n.id, n.detail]));
  const sharedControls = [], mappedAnswers = [];
  for (const [fact, locations] of citations) {
    const page = await get("GetEvidenceJoin", { fact_key: fact });
    const join = page.data;
    if (page.next || join.factKeys?.length !== 1 || join.factKeys[0] !== fact) throw new Error("Unbound fact.");
    const keys = new Set((join.controls ?? []).map(c => c.controlKey).filter(id));
    const controls = [];
    for (const { controlKey, controlObjectId } of data.controls ?? []) {
      if (!keys.has(controlKey) || !graph.controls.includes(controlObjectId)) continue;
      if (ruleId && (controlKeys.get(controlObjectId) !== controlKey ||
          !Array.isArray(join.ruleIds) || !join.ruleIds.includes(ruleId))) continue;
      controls.push({ controlObjectId, controlKey });
    }
    if (!controls.length) gaps.add("fact_without_shared_control");
    if (ruleId) {
      for (const control of controls) {
        for (const location of locations) mappedAnswers.push({ ...location, fact, ruleId, ...control });
      }
    } else sharedControls.push({ fact, controls });
  }
  return ruleId ? { mappedAnswers } : { sharedControls };
}

function population(data, checkObjectId, gaps) {
  const entries = (data.typedPopulations ?? []).filter(p => p.populationId === "production_changes");
  const entry = entries[0];
  if (entries.length !== 1 || !entry.requested || !entry.controlIds?.length ||
      !Number.isInteger(entry.sources) || entry.sources < 1 || !data.periodStart || !data.periodEnd || !data.projectionDigest || data.periodNotStarted) {
    throw new Error("Production population unavailable.");
  }
  const matches = [];
  for (const { controlId, populations = [], unavailable } of data.workpapers ?? []) {
    if (!entry.controlIds.includes(controlId) || unavailable) continue;
    for (const p of populations) {
      if (p.populationId !== entry.populationId || p.testObjectId !== checkObjectId || !id(p.testKey)) continue;
      const checks = (p.checks ?? []).map(({ kind, passed, againstRead, unmatchedCount }) =>
        ({ kind, passed: passed === true, againstRead, unmatchedCount }));
      if (!p.rosterKnown || p.truncated || p.measuring || p.uncovered?.length ||
          !checks.length || checks.some(c => !c.passed)) gaps.add("incomplete_test_population");
      matches.push({ controlId, testKey: p.testKey, lastReadAt: p.lastReadAt, itemCount: p.itemCount,
        rosterKnown: p.rosterKnown === true, truncated: Boolean(p.truncated), checks });
    }
  }
  if (!matches.length) gaps.add("test_outside_production_population");
  if (!entry.complete) gaps.add("incomplete_production_population");
  return { periodStart: data.periodStart, periodEnd: data.periodEnd, projectionDigest: data.projectionDigest,
    reportedComplete: entry.complete === true, sources: entry.sources, matches };
}

function observedValue(row, path) {
  const fields = (row.observed ?? []).filter(field => field.path === path);
  return fields.length === 1 && id(fields[0].json) ? JSON.parse(fields[0].json) : null;
}

function prNumber(value) {
  return (id(value) || Number.isSafeInteger(value)) && /^[1-9][0-9]*$/.test(String(value)) ? String(value) : null;
}

function mergeTime(value) {
  // GitHub merge receipts use seconds. Require an explicit offset and never
  // round away fractional precision to make two different times agree.
  const instant = /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/;
  if (!id(value) || !instant.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    return null;
  }
  return value;
}

async function observations(get, checkObjectId, sourceSha, expectedMerge, gaps) {
  const seen = new Set(), tokens = new Set(), matches = [];
  const params = { test_object_ids: [checkObjectId], page_size: 10 };
  let total;
  for (;;) {
    const { data, next } = await get("ListControlTestResults", { ...params });
    const { rows = [], nextPageToken } = data;
    total ??= data.total ?? 0;
    if (data.truncated || data.unavailableTestObjectIds?.length || !Number.isInteger(total) ||
        (data.total ?? 0) !== total) throw new Error("Partial test results.");
    for (const row of rows) {
      if (row.testObjectId !== checkObjectId || !id(row.resourceId) || seen.has(row.resourceId)) {
        throw new Error("Unbound resource.");
      }
      seen.add(row.resourceId);
      const observed = observedValue(row, "source_commit");
      if (!id(observed) || !/^[0-9a-f]{40}$/.test(observed)) {
        gaps.add("source_commit_unavailable");
        continue;
      }
      if (observed !== sourceSha) continue;
      const { resourceId, evaluationId, sourceRecordId, connectorRunId, sourceObservedAt, evaluatedAt,
        state, coverage, collectionIssue, rule } = row;
      if (!id(evaluationId) || !id(sourceRecordId) || !id(connectorRunId) || !sourceObservedAt || !evaluatedAt ||
          !id(rule?.ruleId) || row.projectCensusUnknown || row.regionCensusUnknown ||
          row.missingProjects?.length || row.missingRegions?.length ||
          coverage !== "complete" || collectionIssue || row.missingFields?.length || rule.recomputedDiffers) {
        gaps.add("incomplete_source_observation");
      }
      const number = observedValue(row, "merged_change.number");
      const time = observedValue(row, "merged_change.merged_at");
      const pullRequest = prNumber(number);
      const mergedAt = mergeTime(time);
      let mergeComparison;
      if (!pullRequest || !mergedAt) gaps.add("unbound_merge_observation");
      if (expectedMerge) {
        if (!pullRequest || !mergedAt) mergeComparison = "unavailable";
        else if (pullRequest === prNumber(expectedMerge.pullRequest) &&
                 Date.parse(mergedAt) === Date.parse(expectedMerge.mergedAt)) mergeComparison = "fields_agree";
        else {
          mergeComparison = "fields_differ";
          gaps.add("merge_observation_differs");
        }
      }
      matches.push({ mergeComparison, resourceId, evaluationId, sourceRecordId, connectorRunId, sourceObservedAt,
        evaluatedAt, state, coverage, collectionIssue, testKey: rule?.ruleId, pullRequest, mergedAt });
    }
    if (!next && !nextPageToken && seen.size === total) break;
    if (!rows.length || seen.size >= total || !id(nextPageToken) || tokens.has(nextPageToken) ||
        next?.read !== "ListControlTestResults" || next.params?.page_token !== nextPageToken ||
        key(next.params.test_object_ids) !== key(params.test_object_ids)) throw new Error("Missing result page.");
    tokens.add(nextPageToken);
    params.page_token = nextPageToken;
  }
  if (!matches.length) gaps.add("no_matching_source_observations");
  return matches;
}

// The Code Reviews page already reads these evaluated PRs. Its preview rows
// may precede evaluation. Only follow a test member with one exact locator.
const pullFamily = "resource_family:github.pull_requests.observed";
const reviewTests = [
  ["approval", "dx.test.code.approval_before_merge/v1", "reviews"],
  ["check", "dx.test.code.check_before_merge/v1", "check_runs"],
];

function reviewMember(widget, [name, testId], repository, number, instant, gaps) {
  const tests = (widget.tests ?? []).filter(test => test.key === name);
  const [test] = tests;
  if (tests.length !== 1 || test.testId !== testId || !id(test.testObjectId) || test.failure || !test.currentDetail) {
    gaps.add("review_test_unavailable");
    return;
  }
  const detail = test.currentDetail;
  if (detail.truncated || detail.unavailableSources?.length) gaps.add("partial_review_evidence");
  const matches = (detail.resources ?? []).filter(row =>
    observedValue(row, "repository_full_name") === repository &&
    prNumber(observedValue(row, "pull_request_id")) === number);
  if (matches.length !== 1) {
    gaps.add(matches.length ? "ambiguous_review_member" : "review_member_unavailable");
    return;
  }
  const [row] = matches;
  const headSha = observedValue(row, "head_sha");
  const seconds = observedValue(row, "merged_at");
  if (row.resourceKind !== "business_object" || !id(row.resourceId) || !id(row.sourceRecordId) ||
      row.sourceFamily !== pullFamily || !id(headSha) || !/^[a-f0-9]{40}$/.test(headSha) ||
      !Number.isSafeInteger(seconds) || seconds * 1000 !== instant) {
    gaps.add("review_member_differs");
    return;
  }
  if (row.missingFields?.length || !row.state || !row.sourceObservedAt || !row.evaluatedAt ||
      row.reason === "rule_population_incomplete") gaps.add("partial_review_evidence");
  if (row.populationDecisionRef || detail.exclusions?.some(e => e.active && (!e.resourceId || e.resourceId === row.resourceId))) {
    gaps.add("review_scope_decision");
  }
  return { objectId: row.resourceId, sourceRecordId: row.sourceRecordId, headSha,
    evidence: { testId, testObjectId: test.testObjectId, state: row.state, sourceState: row.sourceState,
      observedAt: row.sourceObservedAt, evaluatedAt: row.evaluatedAt } };
}

async function githubReview(get, scope, rows, gaps) {
  const { organizationId, workspaceId, repository, sourceSha } = scope;
  const [first] = rows;
  if (!first?.pullRequest || !first.mergedAt || rows.some(row =>
      row.testKey !== "dx-k8s-workload-source-commit-not-merged" || row.pullRequest !== first.pullRequest ||
      Date.parse(row.mergedAt) !== Date.parse(first.mergedAt) || row.mergeComparison === "fields_differ")) {
    gaps.add("unbound_review_target");
    return;
  }
  const widgetId = "reviews.merged_pull_requests";
  const { data: widget, next } = await get("GetTestWidget", { widget_id: widgetId });
  if (widget.widgetId !== widgetId || next || !widget.currentDetailsIncluded) {
    gaps.add("review_details_unavailable");
    return;
  }
  if (widget.truncated || widget.explanation) gaps.add("partial_review_evidence");
  const instant = Date.parse(first.mergedAt);
  const members = reviewTests.map(test => reviewMember(widget, test, repository, first.pullRequest, instant, gaps));
  const [match] = members.filter(Boolean);
  if (!match || gaps.has("review_member_differs") || gaps.has("ambiguous_review_member") ||
      members.some(m => m && (m.objectId !== match.objectId || m.sourceRecordId !== match.sourceRecordId ||
        m.headSha !== match.headSha))) {
    gaps.add("unbound_review_target");
    return;
  }

  const { data, next: more } = await get("GetBusinessObject", { object_id: match.objectId });
  const { object, currentSourceObservation: current } = data;
  const binding = object?.source, envelope = current?.envelope, change = current?.security?.codeChange;
  if (more || data.sourceRecovery || object?.deleted || object?.objectId !== match.objectId ||
      binding?.state !== "BUSINESS_SOURCE_STATE_ACTIVE" || binding.familyStableId !== pullFamily ||
      !id(binding.connectionId) || binding.recordId !== match.sourceRecordId ||
      current?.externalId !== match.sourceRecordId || envelope?.organizationId !== organizationId ||
      envelope.workspaceId !== workspaceId || envelope.providerId !== "github" ||
      envelope.connectionId !== binding.connectionId || envelope.sourceFamilyId !== pullFamily ||
      envelope.lifecycleState !== "PROVIDER_RESOURCE_LIFECYCLE_STATE_ACTIVE" ||
      !id(binding.resourceId) || envelope.stableResourceId !== binding.resourceId || !current.observedAt ||
      change?.repositoryFullName !== repository || !id(change.baseRef) || change.mergeCommitSha !== sourceSha ||
      change.headSha !== match.headSha || prNumber(change.pullRequestId) !== first.pullRequest ||
      Date.parse(mergeTime(change.mergedAt) ?? "") !== instant) {
    gaps.add("github_binding_unverified");
    return;
  }
  for (const family of [pullFamily, ...reviewTests.map(([, , f]) => "resource_family:github." + f + ".observed")]) {
    const sources = (widget.sources ?? []).filter(s => s.providerId === "github" &&
      s.connectionId === binding.connectionId && s.family === family);
    if (sources.length !== 1 || sources[0].state !== "complete") gaps.add("partial_review_evidence");
  }
  return { repository, baseRef: change.baseRef, pullRequest: first.pullRequest, mergedAt: change.mergedAt,
    mergeSha: sourceSha, headSha: match.headSha, objectId: match.objectId, sourceRecordId: match.sourceRecordId,
    observedAt: current.observedAt, approval: members[0]?.evidence, check: members[1]?.evidence,
    reviewerEligibility: "unverified", requiredChecks: "unknown" };
}

export async function readImpact(get, checkObjectId, gaps) {
  if (!id(checkObjectId)) throw new Error("Specify a test object.");
  const { data: view, next } = await get("GetImpactView", { check_object_id: checkObjectId });
  if (next) throw new Error("Unexpected impact continuation.");
  return { graph: impact(view, checkObjectId, gaps), view };
}

export async function traceProductionChange(read, scope) {
  const { checkObjectId, questionnaireId, auditId, sourceSha, expectedMerge } = scope;
  if (!id(checkObjectId) || (sourceSha !== undefined && (!id(sourceSha) || !/^[0-9a-f]{40}$/.test(sourceSha))) ||
      [questionnaireId, auditId].some(value => value !== undefined && !id(value))) {
    throw new Error("Specify a test object and, if supplied, a full source SHA.");
  }
  if (expectedMerge !== undefined && (!sourceSha || expectedMerge?.sourceSha !== sourceSha ||
      !prNumber(expectedMerge.pullRequest) || !mergeTime(expectedMerge.mergedAt))) {
    throw new Error("Provide the same source SHA, a PR number and a merge time with an offset.");
  }
  if (scope.repository !== undefined && (!sourceSha || !id(scope.repository) ||
      !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(scope.repository) || [".", ".."].includes(scope.repository.split("/")[1]))) {
    throw new Error("Supply a full source SHA and a GitHub repository name in owner/repo form.");
  }
  const get = await workspaceReader(read, scope);
  const gaps = new Set();
  const { graph, view } = await readImpact(get, checkObjectId, gaps);
  const result = { graph, authorization: "unverified", periodConclusion: "unknown" };
  // A missing optional entitlement must never prompt a wider read or erase
  // another owner's evidence. Keep raw RPC errors out of the report.
  if (questionnaireId) {
    try {
      result.answers = await reviewImpactInWorkspace(get, scope);
    } catch { gaps.add("questionnaire_unavailable"); }
    if (result.answers) {
      if (result.answers.updating || result.answers.candidates.some(q => q.evidenceChanged)) gaps.add("answer_evidence_changed");
      try {
        Object.assign(result, await answerLinks(get, result.answers, graph, view, gaps));
      } catch { gaps.add("answer_control_join_unavailable"); }
    }
  }
  if (auditId) {
    try {
      const page = await get("ListProgramAuditWorkpapers", { audit_id: auditId, population_ids: ["production_changes"] });
      if (page.next) throw new Error("Unexpected audit continuation.");
      result.audit = { auditId, ...population(page.data, checkObjectId, gaps) };
    } catch { gaps.add("audit_population_unavailable"); }
  }
  if (sourceSha) {
    try {
      const rows = await observations(get, checkObjectId, sourceSha, expectedMerge, gaps);
      if (result.audit && rows.some(row => !result.audit.matches.some(m => m.testKey === row.testKey))) {
        gaps.add("source_outside_audit_test");
      }
      result.source = { sourceSha, rows };
    } catch { gaps.add("source_observations_unavailable"); }
  }
  if (scope.repository && result.source) {
    try {
      result.github = await githubReview(get, scope, result.source.rows, gaps);
    } catch { gaps.add("github_review_unavailable"); }
  }
  return { ...result, gaps: [...gaps] };
}
