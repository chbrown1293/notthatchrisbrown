// Shared by built-in charts and the ones inside AI-written pages.

// Checked in this order for colour-blind separation and contrast against #142114.
export const COLORS = [
    "#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263",
];

export const CONFIG = {
    background: "transparent",
    view: { stroke: null },
    font: "Arial, Helvetica, sans-serif", // a real name, so label widths are measured right
    mark: { tooltip: true, color: COLORS[0] },
    bar: { cornerRadiusEnd: 4, timeUnitBandSize: 0.7 },
    line: { strokeWidth: 2 },
    range: { category: COLORS, heatmap: ["#1f3a5c", "#9cc9ff"], ramp: ["#1f3a5c", "#9cc9ff"] },
    title: { color: "#ffffff", subtitleColor: "#94a3b8", fontSize: 13 },
    axis: {
        labelColor: "#94a3b8",
        labelFontSize: 11,
        labelOverlap: true, // skip labels that would collide on a phone
        titleColor: "#cbd5e1",
        gridColor: "#ffffff1a",
        domainColor: "#ffffff33",
        tickColor: "#ffffff33",
        titleFontWeight: "normal",
    },
    // Underneath, so it doesn't squeeze the chart on a phone.
    legend: {
        orient: "bottom",
        columns: 2,
        columnPadding: 16,
        rowPadding: 6,
        labelColor: "#cbd5e1",
        labelFontSize: 12,
        titleColor: "#cbd5e1",
        titleFontWeight: "normal",
    },
    header: { labelColor: "#cbd5e1", titleColor: "#cbd5e1" },
    text: { color: "#ffffff" },
    rule: { color: "#cbd5e1" },
};
