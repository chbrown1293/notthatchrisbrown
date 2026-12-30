import { useSyncExternalStore } from "react";

const never = () => () => {};

/** Written by the browser, in its own time zone: the server's zone data can be out of date. */
export function LocalTime({ at }: { at: string }) {
    const shown = useSyncExternalStore(
        never,
        () =>
            new Date(at).toLocaleString("en-CA", {
                dateStyle: "medium",
                timeStyle: "short",
            }),
        () => "…",
    );
    return <time dateTime={at}>{shown}</time>;
}
