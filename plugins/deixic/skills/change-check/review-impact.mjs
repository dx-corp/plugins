// A read callback uses the client's existing, scope-bound Deixic connection.
// Only the scenario is local. GetEvidenceJoin owns each theme's dependencies.
const themes = new Map([
  ["reviewer", "change.security_review"],
  ["process", "change.management_process"],
  ["branch", "change.review_required"],
  ["checks", "change.checks_required"],
  ["signed_commits", "change.signed_commits"],
]);

function matches(sources = [], dependencies) {
  return sources.flatMap(source => {
    if (source.kind !== "fact" || !dependencies.has(source.refId)) return [];
    return [{
      fact: source.refId, themes: [...dependencies.get(source.refId)],
      standing: source.standing, observedAt: source.observedAt,
    }];
  });
}

export async function workspaceReader(read, { organizationId, workspaceId }) {
  async function get(name, params) {
    const result = await read({ read: name, params });
    const page = result?.structuredContent ?? result;
    if (result?.isError || page?.isError || page?.error || page?.read !== name ||
        !page.data || page.incomplete) {
      throw new Error(`Cannot establish coverage from ${name}.`);
    }
    return page;
  }

  const { data } = await get("whoami", {});
  if (!organizationId || !workspaceId || data.organization?.id !== organizationId ||
      data.workspace?.id !== workspaceId) throw new Error("Different Deixic workspace.");
  return get;
}

export async function reviewImpact(read, scope) {
  return reviewImpactInWorkspace(await workspaceReader(read, scope), scope);
}

// Share the same scoped reader when combining the questionnaire with other owners.
export async function reviewImpactInWorkspace(get, scope) {
  const { questionnaireId, changes } = scope;
  if (!questionnaireId || !Array.isArray(changes) || !changes.length ||
      changes.some(change => !themes.has(change))) throw new Error("Specify the questionnaire and review changes.");

  const dependencies = new Map();
  for (const change of new Set(changes)) {
    const theme = themes.get(change);
    const join = await get("GetEvidenceJoin", { theme_id: theme });
    const matching = join.data.themes?.filter(row => row.themeId === theme);
    if (join.next || matching?.length !== 1) throw new Error(`Unbound theme ${theme}.`);
    const keys = matching[0].factKeys;
    if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== "string" || !key)) throw new Error(`No dependencies for ${theme}.`);
    for (const key of keys) {
      if (!dependencies.has(key)) dependencies.set(key, new Set());
      dependencies.get(key).add(theme);
    }
  }

  const candidates = [];
  const seen = new Set();
  let revision;
  let updating = false;
  for (;;) {
    const page = await get("GetQuestionnaire", {
      questionnaire_id: questionnaireId, offset: seen.size, page_size: 10,
    });
    const { questionnaire: meta, questions = [], nextOffset, documentChanged } = page.data;
    if (documentChanged || meta?.questionnaireId !== questionnaireId || !meta.documentVersionSha256) {
      throw new Error("Questionnaire source unavailable or changed.");
    }
    const version = [meta.documentVersionSha256, meta.metadataRevision, meta.updatedAt, meta.questionCount].join("/");
    revision ??= version;
    if (version !== revision) throw new Error("Questionnaire changed during the read.");
    updating ||= Boolean(meta.staleUpdating);
    for (const q of questions) {
      if (!q.questionId || seen.has(q.questionId)) throw new Error("Missing or repeated question identity.");
      seen.add(q.questionId);
      const facts = matches(q.sources, dependencies);
      const options = (q.optionAnswers ?? []).flatMap((option, index) => {
        const links = matches(option.sources, dependencies);
        return links.length ? [{ index, selected: option.selected === true, facts: links }] : [];
      });
      if (facts.length || options.length) {
        candidates.push({
          questionId: q.questionId, revision: q.revision, reviewState: q.reviewState,
          evidenceChanged: Boolean(q.evidenceChanged || q.staleApprovedAnswer), facts, options,
        });
      }
    }
    if (!page.next && !nextOffset && seen.size === meta.questionCount) {
      return { questionnaireId, documentVersionSha256: meta.documentVersionSha256, updating, candidates };
    }
    if (!questions.length || !Number.isInteger(meta.questionCount) || seen.size >= meta.questionCount ||
        nextOffset !== seen.size || page.next?.read !== "GetQuestionnaire" ||
        page.next.params?.questionnaire_id !== questionnaireId || page.next.params.offset !== nextOffset) {
      throw new Error("Incomplete questionnaire pages.");
    }
  }
}
