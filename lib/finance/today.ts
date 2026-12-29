/** A moment's calendar date in Eastern time; the server itself runs in UTC. */
export const localDay = (d: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(d);

export const today = () => localDay(new Date());
