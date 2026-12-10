export function bindGuideSession(sessionGen, personId, threadId) {
    return Object.freeze({ sessionGen, personId, threadId });
}
export function matchesGuideSession(a, b) {
    return a.sessionGen === b.sessionGen && a.personId === b.personId && a.threadId === b.threadId;
}
//# sourceMappingURL=adapter.js.map