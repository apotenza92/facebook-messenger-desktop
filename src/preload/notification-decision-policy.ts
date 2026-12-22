type NotificationPayload = {
  title: string;
  body: string;
};

type MutationMuteStateRecheckContext = {
  observedSearchText?: string;
  matchedSearchText?: string;
};

type NotificationCandidate = {
  href: string;
  title: string;
  body: string;
  searchText?: string;
  muted: boolean;
  unread: boolean;
};

type NotificationMatchResult = {
  matchedHref?: string;
  confidence: number;
  ambiguous: boolean;
  muted: boolean;
  reason:
    | "matched"
    | "no-candidates"
    | "low-confidence"
    | "ambiguous-candidates"
    | "muted-conflict"
    | "observed-row-mismatch";
  ambiguityReason?: "placeholder-title";
  placeholderTitle?: string;
  debug?: NotificationDecisionDebug;
};

type ObservedSidebarNotificationDecision = NotificationMatchResult & {
  observedHref?: string;
  matchedObservedHref: boolean;
  shouldNotify: boolean;
};

type NotificationCandidateDebugEntry = {
  href: string;
  title: string;
  muted: boolean;
  unread: boolean;
  score: number;
  reasons: string[];
};

type NotificationDecisionDebug = {
  observedTitle: string;
  observedBody: string;
  observedHref?: string;
  matchedHref?: string;
  matchedObservedHref?: boolean;
  confidence: number;
  muted: boolean;
  finalReason: NotificationMatchResult["reason"];
  topCandidates: NotificationCandidateDebugEntry[];
};

type ScoredNotificationCandidate = {
  candidate: NotificationCandidate;
  score: number;
};

type NotificationDeduper = {
  shouldSuppress: (href: string, nowMs?: number) => boolean;
};

type NotificationCallClassification = {
  isIncomingCall: boolean;
  shouldSuppressNotification: boolean;
  isCallActivity: boolean;
  reason: "incoming-call-pattern" | "call-history-pattern" | "not-call";
  matchedPattern?: string;
  usedTitleOnly?: boolean;
};

type NotificationActivityPolicyApi = {
  classifyCallNotification: (
    payload: NotificationPayload,
  ) => NotificationCallClassification;
  classifyGroupManagementNotification?: (payload: NotificationPayload) => {
    isGroupManagement: boolean;
    reason: string;
    matchedPattern?: string;
  };
  isLikelyGlobalFacebookNotification: (payload: NotificationPayload) => boolean;
};

type NotificationActivitySuppressionDecision = {
  suppress: boolean;
  reason:
    | "call-history-activity"
    | "group-management-activity"
    | "global-facebook-activity"
    | "message";
  matchedPattern?: string;
};

type InPageFacebookNotificationCardInput = {
  shellText: string;
  text: string;
  hasDismissControl: boolean;
};

type InPageFacebookNotificationCardDecision = {
  suppress: boolean;
  reason:
    | "group-management-card"
    | "missing-notification-shell"
    | "not-group-management";
  matchedPattern?: string;
};

type MessengerMessageProofDecision = {
  allow: boolean;
  reason:
    | "direct-or-unknown-thread-row"
    | "group-sender-body"
    | "group-sender-action"
    | "group-row-non-message-shape";
};

type NotificationDecisionPolicyApi = {
  resolveNativeNotificationTarget: (
    payload: NotificationPayload,
    unreadRows: NotificationCandidate[],
  ) => NotificationMatchResult;
  resolveObservedSidebarNotificationTarget?: (
    payload: NotificationPayload,
    observedHref: string | undefined,
    unreadRows: NotificationCandidate[],
  ) => ObservedSidebarNotificationDecision;
  createNotificationDeduper: (ttlMs?: number) => NotificationDeduper;
  isLikelyGlobalFacebookNotification: (payload: NotificationPayload) => boolean;
  isLikelySelfAuthoredMessagePreview: (payload: NotificationPayload) => boolean;
  shouldSuppressSelfAuthoredNotification: (
    payloads: Array<NotificationPayload | null | undefined>,
  ) => boolean;
  classifyCallNotification: (
    payload: NotificationPayload,
  ) => NotificationCallClassification;
  classifyGroupManagementNotification?: (payload: NotificationPayload) => {
    isGroupManagement: boolean;
    reason: string;
    matchedPattern?: string;
  };
  shouldSuppressBrowserNotificationActivity?: (
    payload: NotificationPayload,
  ) => NotificationActivitySuppressionDecision;
  shouldSuppressInPageFacebookNotificationCard?: (
    input: InPageFacebookNotificationCardInput,
  ) => InPageFacebookNotificationCardDecision;
  evaluateMessengerMessageProof?: (
    payload: NotificationPayload,
    candidate: NotificationCandidate,
  ) => MessengerMessageProofDecision;
  shouldSnapshotFreshUnreadOnBoundary: (reason: string) => boolean;
  classifyMutationMuteStateRecheckReason?: (
    observed: NotificationPayload,
    matched: NotificationPayload,
    context?: MutationMuteStateRecheckContext,
  ) => {
    shouldRecheck: boolean;
    reason:
      | "sender-media-placeholder"
      | "sender-preview-placeholder"
      | "group-sender-preview"
      | "none";
  };
};

const MIN_CONFIDENCE = 0.55;
const AMBIGUITY_DELTA = 0.14;
const MUTED_CONFLICT_SCORE_FLOOR = 0.2;
const OPTIONAL_TERMINAL_PUNCTUATION = "[.!…]?";
const TERSE_SENDER_BODY_PATTERNS: RegExp[] = [
  new RegExp(
    `^(?:[a-z0-9.'_-]+\\s+)?sent (?:you )?a message${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
  new RegExp(
    `^(?:[a-z0-9.'_-]+\\s+)?new message${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
  new RegExp(
    `^(?:[a-z0-9.'_-]+\\s+)?sent (?:an? )?(?:photo|video|attachment|gif|sticker|link|file|voice message|audio message|reel)${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
  new RegExp(
    `^(?:[a-z0-9.'_-]+\\s+)?shared (?:a|an) link${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
];

const PLACEHOLDER_NOTIFICATION_TITLE_PATTERNS: RegExp[] = [
  /^facebook user(?:\s+\d+)?$/i,
  /^new message$/i,
  /^new messages$/i,
  /^notification$/i,
  /^notifications$/i,
  /^new notification$/i,
  /^new notifications$/i,
  /^\d+\s+new messages?$/i,
  /^messenger notification$/i,
];

const SENDER_STYLE_BODY_CAPTURE_PATTERNS: RegExp[] = [
  new RegExp(
    `^(.+?)\\s+(sent (?:you )?a message${OPTIONAL_TERMINAL_PUNCTUATION})$`,
    "i",
  ),
  new RegExp(
    `^(.+?)\\s+(new message${OPTIONAL_TERMINAL_PUNCTUATION})$`,
    "i",
  ),
  new RegExp(
    `^(.+?)\\s+(sent (?:an? )?(?:photo|video|attachment|gif|sticker|link|file|voice message|audio message|reel)${OPTIONAL_TERMINAL_PUNCTUATION})$`,
    "i",
  ),
  new RegExp(
    `^(.+?)\\s+(shared (?:a|an) link${OPTIONAL_TERMINAL_PUNCTUATION})$`,
    "i",
  ),
];

const SENDER_STYLE_BODY_ONLY_PATTERNS: RegExp[] = [
  new RegExp(
    `^sent (?:you )?a message${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
  new RegExp(`^new message${OPTIONAL_TERMINAL_PUNCTUATION}$`, "i"),
  new RegExp(
    `^sent (?:an? )?(?:photo|video|attachment|gif|sticker|link|file|voice message|audio message|reel)${OPTIONAL_TERMINAL_PUNCTUATION}$`,
    "i",
  ),
  new RegExp(`^shared (?:a|an) link${OPTIONAL_TERMINAL_PUNCTUATION}$`, "i"),
];

function resolveSharedNotificationActivityPolicy(
  fallback: NotificationActivityPolicyApi,
): NotificationActivityPolicyApi {
  const globalPolicy = (
    globalThis as typeof globalThis & {
      __mdNotificationActivityPolicy?: Partial<NotificationActivityPolicyApi>;
    }
  ).__mdNotificationActivityPolicy;

  if (
    globalPolicy &&
    typeof globalPolicy.classifyCallNotification === "function" &&
    typeof globalPolicy.isLikelyGlobalFacebookNotification === "function"
  ) {
    return globalPolicy as NotificationActivityPolicyApi;
  }

  try {
    if (typeof require === "function") {
      const requiredPolicy = require("../shared/notification-activity-policy.ts");
      if (
        requiredPolicy &&
        typeof requiredPolicy.classifyCallNotification === "function" &&
        typeof requiredPolicy.isLikelyGlobalFacebookNotification === "function"
      ) {
        return requiredPolicy as NotificationActivityPolicyApi;
      }
    }
  } catch {
    // Browser injection path has no CommonJS loader; fall back to local helpers.
  }

  return fallback;
}

function normalizeText(value: string): string {
  return (value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function tokenize(value: string): string[] {
  const normalized = normalizeText(value).replace(/[^a-z0-9]+/g, " ");
  if (!normalized) return [];
  return normalized.split(" ").filter((token) => token.length >= 2);
}

function tokensLikelyReferenceSameName(a: string, b: string): boolean {
  const aTokens = tokenize(a);
  const bTokens = tokenize(b);
  if (aTokens.length === 0 || bTokens.length === 0) return false;

  return aTokens.some((aToken) =>
    bTokens.some((bToken) => {
      if (aToken === bToken) return true;
      const shorter =
        aToken.length <= bToken.length ? aToken : bToken;
      const longer =
        aToken.length <= bToken.length ? bToken : aToken;
      return shorter.length >= 3 && longer.startsWith(shorter);
    }),
  );
}

function tokenOverlapRatio(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const aSet = new Set(a);
  const bSet = new Set(b);
  let intersection = 0;
  aSet.forEach((token) => {
    if (bSet.has(token)) {
      intersection += 1;
    }
  });

  const denominator = Math.max(aSet.size, bSet.size, 1);
  return intersection / denominator;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function describeNotificationCandidateReasons(
  payload: NotificationPayload,
  candidate: NotificationCandidate,
): string[] {
  const reasons: string[] = [];
  const payloadTitle = normalizeText(payload.title);
  const payloadBody = normalizeText(payload.body);
  const candidateTitle = normalizeText(candidate.title);
  const candidateBody = normalizeText(candidate.body);
  const searchCorpus = buildCandidateSearchCorpus(candidate);

  if (payloadTitle && candidateTitle && payloadTitle === candidateTitle) {
    reasons.push("title-exact");
  } else if (
    tokenOverlapRatio(tokenize(payload.title), tokenize(candidate.title)) >= 0.5
  ) {
    reasons.push("title-overlap");
  }

  if (
    payloadBody &&
    bodyCorroboratesCandidate(payload.body, candidate.body, searchCorpus)
  ) {
    reasons.push("body-corroborated");
  } else if (payloadBody && searchCorpus.includes(payloadBody)) {
    reasons.push("search-corpus-body-match");
  }

  const senderActor =
    extractSenderStyleActor(candidateBody) ??
    extractSenderStyleActor(candidate.searchText || "");
  if (payloadTitle && senderActor && areLikelySamePersonName(payloadTitle, senderActor)) {
    reasons.push("sender-actor-match");
  }

  if (candidate.muted) {
    reasons.push("muted");
  }
  if (candidate.unread) {
    reasons.push("unread");
  }

  if (reasons.length === 0) {
    reasons.push("score-only");
  }

  return reasons;
}

function buildNotificationDecisionDebug(input: {
  payload: NotificationPayload;
  scored: ScoredNotificationCandidate[];
  matchedHref?: string;
  observedHref?: string;
  matchedObservedHref?: boolean;
  confidence: number;
  muted: boolean;
  finalReason: NotificationMatchResult["reason"];
}): NotificationDecisionDebug {
  return {
    observedTitle: String(input.payload.title || "").replace(/\s+/g, " ").trim(),
    observedBody: String(input.payload.body || "").replace(/\s+/g, " ").trim(),
    observedHref: input.observedHref,
    matchedHref: input.matchedHref,
    matchedObservedHref: input.matchedObservedHref,
    confidence: input.confidence,
    muted: input.muted,
    finalReason: input.finalReason,
    topCandidates: input.scored.slice(0, 3).map((entry) => ({
      href: entry.candidate.href,
      title: entry.candidate.title,
      muted: entry.candidate.muted,
      unread: entry.candidate.unread,
      score: entry.score,
      reasons: describeNotificationCandidateReasons(input.payload, entry.candidate),
    })),
  };
}

function extractSenderStyleActor(value: string): string | null {
  const normalized = normalizeText(value);
  if (!normalized) return null;

  for (const pattern of SENDER_STYLE_BODY_CAPTURE_PATTERNS) {
    const match = normalized.match(pattern);
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return null;
}

function normalizeSenderStyleBody(value: string): string | null {
  const normalized = normalizeText(value);
  if (!normalized) return null;

  for (const pattern of SENDER_STYLE_BODY_CAPTURE_PATTERNS) {
    const match = normalized.match(pattern);
    if (match?.[2]) {
      return match[2].trim();
    }
  }

  if (SENDER_STYLE_BODY_ONLY_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return normalized;
  }

  return null;
}

function areLikelySamePersonName(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  const normalizedLeft = normalizeText(String(left || ""));
  const normalizedRight = normalizeText(String(right || ""));
  if (!normalizedLeft || !normalizedRight) return false;
  if (normalizedLeft === normalizedRight) return true;

  const shorter =
    normalizedLeft.length <= normalizedRight.length
      ? normalizedLeft
      : normalizedRight;
  const longer =
    normalizedLeft.length <= normalizedRight.length
      ? normalizedRight
      : normalizedLeft;

  if (shorter.length >= 3 && longer.includes(shorter)) {
    return true;
  }

  return tokensLikelyReferenceSameName(normalizedLeft, normalizedRight);
}

function buildCandidateSearchCorpus(candidate: NotificationCandidate): string {
  return normalizeText(
    `${candidate.title || ""} ${candidate.body || ""} ${candidate.searchText || ""}`,
  );
}

function bodyCorroboratesCandidate(
  payloadBody: string,
  candidateBody: string,
  candidateSearchCorpus: string,
): boolean {
  const normalizedPayloadBody = normalizeText(payloadBody);
  if (!normalizedPayloadBody) return false;

  const normalizedCandidateBody = normalizeText(candidateBody);
  const normalizedCandidateCorpus = normalizeText(candidateSearchCorpus);

  if (
    normalizedCandidateBody &&
    (normalizedPayloadBody === normalizedCandidateBody ||
      normalizedCandidateBody.includes(normalizedPayloadBody) ||
      normalizedPayloadBody.includes(normalizedCandidateBody))
  ) {
    return true;
  }

  if (
    normalizedCandidateCorpus &&
    normalizedCandidateCorpus.includes(normalizedPayloadBody)
  ) {
    return true;
  }

  const payloadTokens = tokenize(normalizedPayloadBody);
  if (payloadTokens.length === 0) return false;

  return (
    tokenOverlapRatio(payloadTokens, tokenize(normalizedCandidateBody)) >= 0.5 ||
    tokenOverlapRatio(payloadTokens, tokenize(normalizedCandidateCorpus)) >= 0.5
  );
}

function isTerseSenderTitlePayload(payload: NotificationPayload): boolean {
  const payloadBody = normalizeText(payload.body);
  if (!payloadBody) return true;
  return TERSE_SENDER_BODY_PATTERNS.some((pattern) =>
    pattern.test(payloadBody),
  );
}

function createMutedConflictResult(
  confidence: number,
  options: {
    ambiguityReason?: "placeholder-title";
    placeholderTitle?: string;
    debug?: NotificationDecisionDebug;
  } = {},
): NotificationMatchResult {
  return {
    confidence,
    ambiguous: true,
    muted: true,
    reason: "muted-conflict",
    ambiguityReason: options.ambiguityReason,
    placeholderTitle: options.placeholderTitle,
    debug: options.debug,
  };
}

function getPlaceholderNotificationText(value: string): string | null {
  const normalizedValue = normalizeText(value);
  if (!normalizedValue) return null;

  if (
    PLACEHOLDER_NOTIFICATION_TITLE_PATTERNS.some((pattern) =>
      pattern.test(normalizedValue),
    )
  ) {
    return normalizedValue;
  }

  return null;
}

function getPlaceholderNotificationTitle(
  payload: NotificationPayload,
): string | null {
  return getPlaceholderNotificationText(payload.title);
}

function getPlaceholderNotificationBody(
  payload: NotificationPayload,
): string | null {
  return getPlaceholderNotificationText(payload.body);
}

function computeCandidateScore(
  payload: NotificationPayload,
  candidate: NotificationCandidate,
): number {
  const payloadTitle = normalizeText(payload.title);
  const payloadBody = normalizeText(payload.body);
  const candidateTitle = normalizeText(candidate.title);
  const candidateBody = normalizeText(candidate.body);
  const candidateSearchCorpus = buildCandidateSearchCorpus(candidate);

  const payloadTitleTokens = tokenize(payloadTitle);
  const payloadBodyTokens = tokenize(payloadBody);
  const candidateTitleTokens = tokenize(candidateTitle);
  const candidateBodyTokens = tokenize(candidateBody);
  const candidateSearchTokens = tokenize(candidateSearchCorpus);

  let score = 0;

  if (payloadTitle && candidateTitle) {
    if (payloadTitle === candidateTitle) {
      score += 0.66;
    } else if (
      payloadTitle.includes(candidateTitle) ||
      candidateTitle.includes(payloadTitle)
    ) {
      score += 0.45;
    }
  }

  score += tokenOverlapRatio(payloadTitleTokens, candidateTitleTokens) * 0.22;
  score += tokenOverlapRatio(payloadBodyTokens, candidateBodyTokens) * 0.2;
  score += tokenOverlapRatio(payloadBodyTokens, candidateTitleTokens) * 0.12;
  score += tokenOverlapRatio(payloadTitleTokens, candidateSearchTokens) * 0.18;
  score += tokenOverlapRatio(payloadBodyTokens, candidateSearchTokens) * 0.08;

  if (
    payloadBody &&
    candidateTitle &&
    payloadTitle &&
    payloadTitle !== candidateTitle &&
    payloadBody.includes(candidateTitle)
  ) {
    score += 0.34;
  }

  if (candidateBody && payloadTitle && candidateBody.includes(payloadTitle)) {
    score += 0.14;
  }

  if (
    payloadTitle &&
    candidateSearchCorpus &&
    payloadTitle !== candidateTitle &&
    candidateSearchCorpus.includes(payloadTitle)
  ) {
    score += 0.16;
  }

  const payloadBodyLooksSenderStyle = Boolean(
    normalizeSenderStyleBody(payloadBody),
  );
  const titleOnlyBodyMismatch =
    Boolean(payloadTitle) &&
    Boolean(payloadBody) &&
    Boolean(candidateTitle) &&
    payloadTitle === candidateTitle &&
    !payloadBodyLooksSenderStyle &&
    !bodyCorroboratesCandidate(payloadBody, candidateBody, candidateSearchCorpus);

  if (titleOnlyBodyMismatch) {
    // Prevent person-title Facebook/social notifications from winning purely on
    // sender-name equality when the body does not corroborate the unread row.
    score -= 0.42;
  }

  if (!candidate.unread) {
    score -= 0.2;
  }

  return clampScore(score);
}

function resolveNativeNotificationTarget(
  payload: NotificationPayload,
  unreadRows: NotificationCandidate[],
): NotificationMatchResult {
  const scored: ScoredNotificationCandidate[] = Array.isArray(unreadRows)
    ? unreadRows
        .map((candidate) => ({
          candidate,
          score: computeCandidateScore(payload, candidate),
        }))
        .sort((a, b) => b.score - a.score)
    : [];

  if (!Array.isArray(unreadRows) || unreadRows.length === 0) {
    return {
      confidence: 0,
      ambiguous: true,
      muted: false,
      reason: "no-candidates",
      debug: buildNotificationDecisionDebug({
        payload,
        scored,
        confidence: 0,
        muted: false,
        finalReason: "no-candidates",
      }),
    };
  }

  const top = scored[0];
  const second = scored[1];
  const placeholderTitle = getPlaceholderNotificationTitle(payload);
  const placeholderBody = getPlaceholderNotificationBody(payload);
  const hasMutedUnreadCandidate = unreadRows.some(
    (candidate) => candidate.muted,
  );
  const createMutedConflict = (
    confidence: number,
    options: {
      ambiguityReason?: "placeholder-title";
      placeholderTitle?: string;
    } = {},
  ): NotificationMatchResult =>
    createMutedConflictResult(confidence, {
      ...options,
      debug: buildNotificationDecisionDebug({
        payload,
        scored,
        confidence,
        muted: true,
        finalReason: "muted-conflict",
      }),
    });

  if (!top || top.score < MIN_CONFIDENCE) {
    if (placeholderTitle && hasMutedUnreadCandidate) {
      return createMutedConflict(top?.score ?? 0, {
        ambiguityReason: "placeholder-title",
        placeholderTitle,
      });
    }

    return {
      confidence: top?.score ?? 0,
      ambiguous: true,
      muted: false,
      reason: "low-confidence",
      debug: buildNotificationDecisionDebug({
        payload,
        scored,
        confidence: top?.score ?? 0,
        muted: false,
        finalReason: "low-confidence",
      }),
    };
  }

  const payloadTitle = normalizeText(payload.title);
  const payloadBody = normalizeText(payload.body);
  const topTitle = normalizeText(top.candidate.title);
  const topLooksLikeSenderTitle =
    Boolean(payloadTitle) && Boolean(topTitle) && payloadTitle === topTitle;
  const terseSenderPayload =
    topLooksLikeSenderTitle && isTerseSenderTitlePayload(payload);
  const payloadSenderBody = normalizeSenderStyleBody(payloadBody);

  for (const alternative of scored.slice(1)) {
    if (!alternative.candidate.muted || top.candidate.muted) continue;
    const alternativeTitle = normalizeText(alternative.candidate.title);
    const alternativeBody = normalizeText(alternative.candidate.body);
    const alternativeSearchCorpus = buildCandidateSearchCorpus(
      alternative.candidate,
    );
    const alternativeSenderActor =
      extractSenderStyleActor(alternativeBody) ??
      extractSenderStyleActor(alternative.candidate.searchText || "");
    const alternativeSenderBody =
      normalizeSenderStyleBody(alternativeBody) ??
      normalizeSenderStyleBody(alternative.candidate.searchText || "");
    if (!alternativeTitle || alternativeTitle === topTitle) continue;

    const explicitMutedGroupReference =
      payloadBody.includes(`in ${alternativeTitle}`) &&
      alternative.score >= MIN_CONFIDENCE - 0.1;
    const terseMutedGroupConflict =
      terseSenderPayload &&
      alternative.score >= MUTED_CONFLICT_SCORE_FLOOR &&
      Boolean(payloadTitle) &&
      alternativeSearchCorpus.includes(payloadTitle);
    const terseMutedGroupAliasConflict =
      terseSenderPayload &&
      Boolean(payloadSenderBody) &&
      payloadSenderBody === alternativeSenderBody &&
      areLikelySamePersonName(payloadTitle, alternativeSenderActor);
    // If the muted group's sidebar preview contains the notification body verbatim,
    // the notification almost certainly originated from that muted group even when
    // the sender also has an unmuted 1:1 DM (which would otherwise win the score race).
    const mutedGroupPreviewContainsBody =
      payloadBody.length >= 6 &&
      alternativeSearchCorpus.length > 0 &&
      alternativeSearchCorpus.includes(payloadBody);

    if (
      explicitMutedGroupReference ||
      terseMutedGroupConflict ||
      terseMutedGroupAliasConflict ||
      mutedGroupPreviewContainsBody
    ) {
      return createMutedConflict(
        top.score,
        placeholderTitle
          ? {
              ambiguityReason: "placeholder-title",
              placeholderTitle,
            }
          : {},
      );
    }
  }

  if (placeholderTitle && hasMutedUnreadCandidate) {
    const payloadBody = normalizeText(payload.body);
    const mutedPreviewOverlap = scored.some(
      (entry) =>
        entry.candidate.muted &&
        entry.score >= MUTED_CONFLICT_SCORE_FLOOR &&
        ((payloadBody.length >= 4 &&
          buildCandidateSearchCorpus(entry.candidate).includes(payloadBody)) ||
          tokenOverlapRatio(
            tokenize(payloadBody),
            tokenize(
              buildCandidateSearchCorpus(entry.candidate),
            ),
          ) >= 0.5),
    );

    if (mutedPreviewOverlap) {
      return createMutedConflict(top.score, {
        ambiguityReason: "placeholder-title",
        placeholderTitle,
      });
    }
  }

  if (placeholderBody && hasMutedUnreadCandidate) {
    const payloadTitle = normalizeText(payload.title);
    const mutedPreviewOverlapFromTitle = scored.some(
      (entry) =>
        entry.candidate.muted &&
        entry.score >= MUTED_CONFLICT_SCORE_FLOOR &&
        payloadTitle.length >= 8 &&
        payloadTitle !== normalizeText(entry.candidate.title) &&
        (buildCandidateSearchCorpus(entry.candidate).includes(payloadTitle) ||
          tokenOverlapRatio(
            tokenize(payloadTitle),
            tokenize(buildCandidateSearchCorpus(entry.candidate)),
          ) >= 0.6),
    );

    if (mutedPreviewOverlapFromTitle) {
      return createMutedConflict(top.score);
    }
  }

  if (second) {
    const secondTitle = normalizeText(second.candidate.title);
    const bodyReferencesSecondGroup =
      Boolean(secondTitle) && payloadBody.includes(`in ${secondTitle}`);
    const bodyReferencesTopGroup =
      Boolean(topTitle) && payloadBody.includes(`in ${topTitle}`);

    // Sender-title payloads that explicitly reference a different group title
    // are treated as ambiguous to prevent muted-group leaks.
    if (
      bodyReferencesSecondGroup &&
      topTitle === payloadTitle &&
      second.score >= MIN_CONFIDENCE - 0.1
    ) {
      if (second.candidate.muted) {
        return createMutedConflict(top.score);
      }
      return {
        confidence: top.score,
        ambiguous: true,
        muted: false,
        reason: "ambiguous-candidates",
        debug: buildNotificationDecisionDebug({
          payload,
          scored,
          confidence: top.score,
          muted: false,
          finalReason: "ambiguous-candidates",
        }),
      };
    }

    if (
      bodyReferencesTopGroup &&
      secondTitle === payloadTitle &&
      second.score >= MIN_CONFIDENCE - 0.1
    ) {
      if (top.candidate.muted) {
        return createMutedConflict(top.score);
      }
      return {
        confidence: top.score,
        ambiguous: true,
        muted: false,
        reason: "ambiguous-candidates",
        debug: buildNotificationDecisionDebug({
          payload,
          scored,
          confidence: top.score,
          muted: false,
          finalReason: "ambiguous-candidates",
        }),
      };
    }
  }

  if (second && top.score - second.score < AMBIGUITY_DELTA) {
    if (top.candidate.muted || second.candidate.muted) {
      return createMutedConflict(top.score);
    }
    return {
      confidence: top.score,
      ambiguous: true,
      muted: false,
      reason: "ambiguous-candidates",
      debug: buildNotificationDecisionDebug({
        payload,
        scored,
        confidence: top.score,
        muted: false,
        finalReason: "ambiguous-candidates",
      }),
    };
  }

  return {
    matchedHref: top.candidate.href,
    confidence: top.score,
    ambiguous: false,
    muted: top.candidate.muted,
    reason: "matched",
    debug: buildNotificationDecisionDebug({
      payload,
      scored,
      matchedHref: top.candidate.href,
      confidence: top.score,
      muted: top.candidate.muted,
      finalReason: "matched",
    }),
  };
}

function resolveObservedSidebarNotificationTarget(
  payload: NotificationPayload,
  observedHref: string | undefined,
  unreadRows: NotificationCandidate[],
): ObservedSidebarNotificationDecision {
  const match = resolveNativeNotificationTarget(payload, unreadRows);
  const normalizedObservedHref = normalizeText(observedHref || "");
  const normalizedMatchedHref = normalizeText(match.matchedHref || "");
  const matchedObservedHref = normalizedObservedHref
    ? Boolean(normalizedMatchedHref) &&
      normalizedMatchedHref === normalizedObservedHref
    : Boolean(match.matchedHref);

  if (match.ambiguous || !match.matchedHref || match.muted) {
    return {
      ...match,
      observedHref: normalizedObservedHref || undefined,
      matchedObservedHref,
      shouldNotify: false,
      debug: {
        ...(match.debug ||
          buildNotificationDecisionDebug({
            payload,
            scored: [],
            matchedHref: match.matchedHref,
            confidence: match.confidence,
            muted: match.muted,
            finalReason: match.reason,
          })),
        observedHref: normalizedObservedHref || undefined,
        matchedHref: match.matchedHref,
        matchedObservedHref,
        confidence: match.confidence,
        muted: match.muted,
        finalReason: match.reason,
      },
    };
  }

  if (normalizedObservedHref && !matchedObservedHref) {
    return {
      matchedHref: match.matchedHref,
      confidence: match.confidence,
      ambiguous: true,
      muted: false,
      reason: "observed-row-mismatch",
      observedHref: normalizedObservedHref,
      matchedObservedHref: false,
      shouldNotify: false,
      debug: {
        ...(match.debug || buildNotificationDecisionDebug({
          payload,
          scored: [],
          matchedHref: match.matchedHref,
          confidence: match.confidence,
          muted: false,
          finalReason: "observed-row-mismatch",
        })),
        observedHref: normalizedObservedHref,
        matchedHref: match.matchedHref,
        matchedObservedHref: false,
        confidence: match.confidence,
        muted: false,
        finalReason: "observed-row-mismatch",
      },
    };
  }

  return {
    ...match,
    observedHref: normalizedObservedHref || undefined,
    matchedObservedHref,
    shouldNotify: true,
    debug: {
      ...(match.debug || buildNotificationDecisionDebug({
        payload,
        scored: [],
        matchedHref: match.matchedHref,
        confidence: match.confidence,
        muted: match.muted,
        finalReason: match.reason,
      })),
      observedHref: normalizedObservedHref || undefined,
      matchedHref: match.matchedHref,
      matchedObservedHref,
      confidence: match.confidence,
      muted: match.muted,
      finalReason: match.reason,
    },
  };
}

const GLOBAL_SOCIAL_BODY_PATTERNS: RegExp[] = [
  /commented on your/i,
  /replied to your/i,
  /replied to a comment/i,
  /reacted to your/i,
  /liked your/i,
  /shared your/i,
  /mentioned you in/i,
  /tagged you/i,
  /friend request/i,
  /sent you a friend request/i,
  /accepted your friend request/i,
  /followed you/i,
  /new friend suggestion/i,
  /is live now/i,
  /posted in/i,
  /new post in/i,
  /posted a new (?:photo|video|reel|story)/i,
  /invited you/i,
  /birthday/i,
  /suggested for you/i,
  /shared a memory/i,
  /updated (?:their|his|her) (?:profile|cover) photo/i,
  /updated (?:their|his|her) status/i,
  /added (?:a new )?story/i,
  /requested to (?:participate|join)/i,
  /requested membership/i,
  /membership request/i,
  /new notification/i,
  /new notifications/i,
];

const CALL_BODY_PATTERNS: RegExp[] = [
  /calling you/i,
  /incoming (video |audio )?call/i,
  /is calling/i,
  /video call from/i,
  /audio call from/i,
  /wants to (video )?call/i,
  /wants to call/i,
];

const NON_INCOMING_CALL_PATTERNS: RegExp[] = [
  /ongoing call/i,
  /\b[\p{L}\p{M}'’.-]+(?:\s+[\p{L}\p{M}'’.-]+){0,3}\s+called you\b/iu,
  /\byou called\s+[\p{L}\p{M}'’.-]+(?:\s+[\p{L}\p{M}'’.-]+){0,3}\b/iu,
  /\byou started (?:an? )?(?:video |audio )?call\b/i,
  /\bstarted (?:an? )?(?:video |audio )?call\b/i,
  /\b(?:video |audio )?call (?:has )?started\b/i,
  /\bjoined (?:the )?(?:video |audio )?call\b/i,
  /\bjoin(?:ed|ing)? (?:the )?(?:video |audio )?call\b/i,
  /\bcall ended\b/i,
  /\bmissed (?:video |audio )?call\b/i,
  /\bcall cancel(?:ed|led)\b/i,
  /\banswered (?:on|with) another device\b/i,
  /\banswered elsewhere\b/i,
];

function classifyCallNotification(
  payload: NotificationPayload,
): NotificationCallClassification {
  const title = normalizeText(payload.title);
  const body = normalizeText(payload.body);
  const combined = `${title} ${body}`.trim();
  if (!combined) {
    return {
      isIncomingCall: false,
      shouldSuppressNotification: false,
      isCallActivity: false,
      reason: "not-call",
      usedTitleOnly: false,
    };
  }

  const excludedPattern = NON_INCOMING_CALL_PATTERNS.find((pattern) =>
    pattern.test(combined),
  );
  if (excludedPattern) {
    return {
      isIncomingCall: false,
      shouldSuppressNotification: true,
      isCallActivity: true,
      reason: "call-history-pattern",
      matchedPattern: excludedPattern.source,
      usedTitleOnly: false,
    };
  }

  const bodyPattern = CALL_BODY_PATTERNS.find((pattern) => pattern.test(body));
  if (bodyPattern) {
    return {
      isIncomingCall: true,
      shouldSuppressNotification: false,
      isCallActivity: true,
      reason: "incoming-call-pattern",
      matchedPattern: bodyPattern.source,
      usedTitleOnly: false,
    };
  }

  const titlePattern = CALL_BODY_PATTERNS.find((pattern) =>
    pattern.test(title),
  );
  if (titlePattern) {
    return {
      isIncomingCall: true,
      shouldSuppressNotification: false,
      isCallActivity: true,
      reason: "incoming-call-pattern",
      matchedPattern: titlePattern.source,
      usedTitleOnly: true,
    };
  }

  return {
    isIncomingCall: false,
    shouldSuppressNotification: false,
    isCallActivity: false,
    reason: "not-call",
    usedTitleOnly: false,
  };
}

function isLikelyGlobalFacebookNotification(
  payload: NotificationPayload,
): boolean {
  const title = normalizeText(payload.title);
  const body = normalizeText(payload.body);

  if (!title && !body) return false;

  if (classifyCallNotification(payload).isIncomingCall) {
    return false;
  }

  if (
    typeof notificationActivityPolicy.classifyGroupManagementNotification ===
      "function" &&
    notificationActivityPolicy.classifyGroupManagementNotification(payload)
      .isGroupManagement
  ) {
    return true;
  }

  const titleIsFacebookShell =
    title === "facebook" ||
    title.startsWith("facebook ") ||
    /^facebook user(?:\b|$)/.test(title) ||
    title === "meta" ||
    title.startsWith("meta ") ||
    title === "notification" ||
    title === "notifications" ||
    title === "new notification" ||
    title === "new notifications" ||
    title === "new message" ||
    title === "new messages" ||
    /^\d+\s+new messages?$/.test(title);

  const hasSocialSignal = GLOBAL_SOCIAL_BODY_PATTERNS.some((pattern) =>
    pattern.test(body),
  );

  // Only suppress when we have both a Facebook-shell title and a strong
  // social/activity signal to avoid dropping real Messenger chat alerts.
  return titleIsFacebookShell && hasSocialSignal;
}

const BROWSER_SOCIAL_ACTIVITY_SHELL_TITLE_PATTERNS: RegExp[] = [
  /^activity$/i,
  /^new activity$/i,
  /^group activity$/i,
  /^group notification$/i,
  /^facebook group activity$/i,
];

const BROWSER_SOCIAL_ACTIVITY_BODY_PATTERNS: RegExp[] = [
  /^someone liked your answer(?: to (?:their|a|the) question)?\b/i,
  /^someone liked your (?:question|comment|reply|post)\b/i,
];

const BROWSER_GROUP_FEED_ACTIVITY_BODY_PATTERNS: RegExp[] = [
  /^(?:someone|[\p{L}\p{M}'’.-]+(?:\s+[\p{L}\p{M}'’.-]+){0,5})\s+(?:posted|commented|replied|shared|mentioned|tagged|invited)\b.*\b(?:in|on|to)\b/iu,
  /^new posts? in\b/i,
  /^\d+\s+new posts? in\b/i,
];

function isLikelyBrowserSocialActivityNotification(
  payload: NotificationPayload,
): boolean {
  const title = normalizeText(payload.title);
  const body = normalizeText(payload.body);
  if (!body) return false;

  const titleLooksLikeActivityShell =
    BROWSER_SOCIAL_ACTIVITY_SHELL_TITLE_PATTERNS.some((pattern) =>
      pattern.test(title),
    );
  if (!titleLooksLikeActivityShell) return false;

  return BROWSER_SOCIAL_ACTIVITY_BODY_PATTERNS.some((pattern) =>
    pattern.test(body),
  );
}

function isLikelyBrowserGroupFeedActivityNotification(
  payload: NotificationPayload,
): boolean {
  const body = String(payload.body || "").replace(/\s+/g, " ").trim();
  if (!body || body.includes(":")) return false;
  if (/^(?:i|we|you)\s+/i.test(body)) return false;

  return BROWSER_GROUP_FEED_ACTIVITY_BODY_PATTERNS.some((pattern) =>
    pattern.test(body),
  );
}

const notificationActivityPolicy = resolveSharedNotificationActivityPolicy({
  classifyCallNotification,
  isLikelyGlobalFacebookNotification,
});

const SELF_AUTHORED_BODY_PATTERNS: RegExp[] = [
  /^you(?::|\s|$)/i,
  /^you sent\b/i,
  /^you replied\b/i,
  /^you reacted\b/i,
  /^you liked\b/i,
  /^you shared\b/i,
  /^you mentioned\b/i,
  /^you edited\b/i,
  /^you removed\b/i,
  /^you unsent\b/i,
  /^sent by you\b/i,
  // Messenger can surface the local composer preview as "Draft: …" when an
  // incoming message lands before the draft is sent. Treat that as self-authored
  // so we fail closed instead of leaking the unsent text via a desktop alert.
  /^draft:(?:\s|$)/i,
];

function isLikelySelfAuthoredMessagePreview(
  payload: NotificationPayload,
): boolean {
  const body = String(payload.body || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!body) return false;

  return SELF_AUTHORED_BODY_PATTERNS.some((pattern) => pattern.test(body));
}

function shouldSuppressSelfAuthoredNotification(
  payloads: Array<NotificationPayload | null | undefined>,
): boolean {
  return payloads.some((payload) => {
    if (!payload) return false;
    return isLikelySelfAuthoredMessagePreview(payload);
  });
}

function shouldSnapshotFreshUnreadOnBoundary(reason: string): boolean {
  const normalizedReason = normalizeText(reason);
  return (
    normalizedReason === "resume" ||
    normalizedReason === "unlock-screen" ||
    normalizedReason === "online-recovery"
  );
}

function isGenericNewMessageBody(value: string): boolean {
  return /^new messages?[.!…]?$/i.test(
    String(value || "").replace(/\s+/g, " ").trim(),
  );
}

function looksLikeSenderMediaActionTitle(value: string): boolean {
  return /\bsent\s+(?:(?:an?|the)\s+|\d+\s+)?(?:photos?|videos?|attachments?|gifs?|stickers?|links?|files?|voice messages?|audio messages?|reels?)[.!…]?$/i.test(
    String(value || "").replace(/\s+/g, " ").trim(),
  );
}

function looksLikeTransientSenderPreviewTitle(value: string): boolean {
  const normalized = String(value || "").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  const match = normalized.match(/^([^:]{1,80}):\s+(.{1,800})$/);
  if (!match) return false;
  const sender = normalizeText(match[1]);
  const preview = normalizeText(match[2]);
  if (!sender || !preview) return false;
  if (preview === "new message" || preview === "new messages") return false;
  if (preview.length > 220 && !/\s/.test(preview)) return false;
  return true;
}

function looksLikeGroupSenderPreviewPayload(payload: NotificationPayload): boolean {
  const title = String(payload.title || "").replace(/\s+/g, " ").trim();
  const body = String(payload.body || "").replace(/\s+/g, " ").trim();
  if (!title || !body || title.includes(":")) return false;

  const match = body.match(/^([^:]{1,80}):\s+(.{1,800})$/);
  if (!match) return false;

  const groupTitle = normalizeText(title);
  const sender = normalizeText(match[1]);
  const preview = normalizeText(match[2]);
  if (!groupTitle || !sender || !preview) return false;
  if (groupTitle === sender) return false;
  if (preview === "new message" || preview === "new messages") return false;
  if (preview.length > 220 && !/\s/.test(preview)) return false;
  return true;
}

function hasGroupConversationMetadata(value: string | undefined): boolean {
  return /\bgroup\s+(?:chat|conversation)\b/i.test(
    String(value || "").replace(/\s+/g, " ").trim(),
  );
}

function evaluateMessengerMessageProof(
  payload: NotificationPayload,
  candidate: NotificationCandidate,
): MessengerMessageProofDecision {
  if (!hasGroupConversationMetadata(candidate.searchText)) {
    return { allow: true, reason: "direct-or-unknown-thread-row" };
  }

  if (
    looksLikeGroupSenderPreviewPayload({
      title: candidate.title,
      body: candidate.body,
    })
  ) {
    return { allow: true, reason: "group-sender-body" };
  }

  const candidateSenderActor = extractSenderStyleActor(candidate.body);
  const candidateSenderBody = normalizeSenderStyleBody(candidate.body);
  const payloadSenderBody = normalizeSenderStyleBody(payload.body);
  if (
    candidateSenderActor &&
    candidateSenderBody &&
    payloadSenderBody &&
    candidateSenderBody === payloadSenderBody &&
    areLikelySamePersonName(payload.title, candidateSenderActor)
  ) {
    return { allow: true, reason: "group-sender-action" };
  }

  return { allow: false, reason: "group-row-non-message-shape" };
}

function classifyMutationMuteStateRecheckReason(
  observed: NotificationPayload,
  matched: NotificationPayload,
  context: MutationMuteStateRecheckContext = {},
): {
  shouldRecheck: boolean;
  reason:
    | "sender-media-placeholder"
    | "sender-preview-placeholder"
    | "group-sender-preview"
    | "none";
} {
  const observedBodyIsGeneric = isGenericNewMessageBody(observed.body);
  const matchedBodyIsGeneric = isGenericNewMessageBody(matched.body);

  if (observedBodyIsGeneric && matchedBodyIsGeneric) {
    if (
      looksLikeSenderMediaActionTitle(observed.title) &&
      looksLikeSenderMediaActionTitle(matched.title)
    ) {
      return { shouldRecheck: true, reason: "sender-media-placeholder" };
    }

    if (
      looksLikeTransientSenderPreviewTitle(observed.title) ||
      looksLikeTransientSenderPreviewTitle(matched.title)
    ) {
      return { shouldRecheck: true, reason: "sender-preview-placeholder" };
    }
  }

  if (
    (hasGroupConversationMetadata(context.observedSearchText) ||
      hasGroupConversationMetadata(context.matchedSearchText)) &&
    looksLikeGroupSenderPreviewPayload(observed) &&
    looksLikeGroupSenderPreviewPayload(matched) &&
    normalizeText(observed.title) === normalizeText(matched.title) &&
    normalizeText(observed.body) === normalizeText(matched.body)
  ) {
    return { shouldRecheck: true, reason: "group-sender-preview" };
  }

  return { shouldRecheck: false, reason: "none" };
}

function createNotificationDeduper(ttlMs = 4000): NotificationDeduper {
  const ttl = Math.max(100, Math.floor(ttlMs));
  const seenByConversation = new Map<string, number>();

  return {
    shouldSuppress: (href: string, nowMs = Date.now()): boolean => {
      const key = normalizeText(href);
      if (!key) return false;

      const previous = seenByConversation.get(key);
      seenByConversation.set(key, nowMs);
      if (previous === undefined) return false;

      return nowMs - previous < ttl;
    },
  };
}

function shouldSuppressBrowserNotificationActivity(
  payload: NotificationPayload,
): NotificationActivitySuppressionDecision {
  const call = notificationActivityPolicy.classifyCallNotification(payload);
  if (call.shouldSuppressNotification) {
    return {
      suppress: true,
      reason: "call-history-activity",
      matchedPattern: call.matchedPattern,
    };
  }

  const groupManagement =
    typeof notificationActivityPolicy.classifyGroupManagementNotification ===
    "function"
      ? notificationActivityPolicy.classifyGroupManagementNotification(payload)
      : null;
  if (groupManagement?.isGroupManagement) {
    return {
      suppress: true,
      reason: "group-management-activity",
      matchedPattern: groupManagement.matchedPattern,
    };
  }

  if (
    notificationActivityPolicy.isLikelyGlobalFacebookNotification(payload) ||
    isLikelyBrowserSocialActivityNotification(payload) ||
    isLikelyBrowserGroupFeedActivityNotification(payload)
  ) {
    return {
      suppress: true,
      reason: "global-facebook-activity",
    };
  }

  return {
    suppress: false,
    reason: "message",
  };
}

function shouldSuppressInPageFacebookNotificationCard(
  input: InPageFacebookNotificationCardInput,
): InPageFacebookNotificationCardDecision {
  const shellText = normalizeText(input.shellText);
  const hasNotificationShell =
    input.hasDismissControl ||
    /(?:^|\s)new notifications?(?:\s|$)/.test(shellText) ||
    /^notifications?$/.test(shellText);

  if (!hasNotificationShell) {
    return {
      suppress: false,
      reason: "missing-notification-shell",
    };
  }

  const classification =
    typeof notificationActivityPolicy.classifyGroupManagementNotification ===
    "function"
      ? notificationActivityPolicy.classifyGroupManagementNotification({
          title: shellText,
          body: input.text,
        })
      : null;

  if (!classification?.isGroupManagement) {
    return {
      suppress: false,
      reason: "not-group-management",
    };
  }

  return {
    suppress: true,
    reason: "group-management-card",
    matchedPattern: classification.matchedPattern,
  };
}

const policyApi: NotificationDecisionPolicyApi = {
  resolveNativeNotificationTarget,
  resolveObservedSidebarNotificationTarget,
  createNotificationDeduper,
  isLikelyGlobalFacebookNotification: (payload) =>
    notificationActivityPolicy.isLikelyGlobalFacebookNotification(payload),
  isLikelySelfAuthoredMessagePreview,
  shouldSuppressSelfAuthoredNotification,
  classifyCallNotification: (payload) =>
    notificationActivityPolicy.classifyCallNotification(payload),
  classifyGroupManagementNotification:
    typeof notificationActivityPolicy.classifyGroupManagementNotification ===
      "function"
      ? (payload) =>
          notificationActivityPolicy.classifyGroupManagementNotification!(
            payload,
          )
      : undefined,
  shouldSuppressBrowserNotificationActivity,
  shouldSuppressInPageFacebookNotificationCard,
  evaluateMessengerMessageProof,
  shouldSnapshotFreshUnreadOnBoundary,
  classifyMutationMuteStateRecheckReason,
};

(globalThis as typeof globalThis & { __mdNotificationDecisionPolicy?: typeof policyApi })
  .__mdNotificationDecisionPolicy = policyApi;

try {
  if (typeof module !== "undefined" && module?.exports) {
    module.exports = policyApi;
  }
} catch {
  // Running in browser context without CommonJS; global binding above is enough.
}
