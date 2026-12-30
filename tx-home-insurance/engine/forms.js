export function classifyForm(formStr) {
    const s = (formStr ?? "").toUpperCase().trim();
    if (s.includes("HV-3") || s.includes("HIGH VALUE"))
        return "HV-3";
    if (s.includes("HO 00 05") || s.includes("HO-5") || s.includes("HO5"))
        return "HO-5";
    if (s.includes("HO-C") || s.includes("HOC"))
        return "HO-C";
    if (s.includes("HO-B") || s.includes("HOM-7020") || s.includes("BROAD FORM"))
        return "HO-B";
    if (s.includes("HO-3RTX") || s.includes("HW-2143") || s.includes("AMENDED") || s.includes("HO-A+") || s.includes("FARMERS FLEX")) {
        return "HO-3-eq";
    }
    if (s.includes("HO-3") || s.includes("HO 00 03") || s.includes("HO3") || s.includes("SPECIAL FORM")) {
        return "HO-3";
    }
    if (s.includes("HO-A") || s.includes("HOA"))
        return "HO-A";
    return "HO-3";
}
export function formatFormGroupLabel(group) {
    switch (group) {
        case "HO-3": return "HO-3";
        case "HO-3-eq": return "HO-3 Eq.";
        case "HO-5": return "HO-5";
        case "HV-3": return "HV-3";
        case "HO-A": return "HO-A";
        case "HO-B": return "HO-B";
        case "HO-C": return "HO-C";
    }
}
export function matchesFormFilter(candidateGroup, anchorGroup, mode) {
    if (mode === "all")
        return true;
    if (mode === "same")
        return candidateGroup === anchorGroup;
    const isHo3Family = (g) => g === "HO-3" || g === "HO-3-eq";
    if (isHo3Family(anchorGroup))
        return isHo3Family(candidateGroup);
    return candidateGroup === anchorGroup;
}
