/** The one place that reads the environment of the process, and whether somebody sits in front of it. */
export const environment = process.env;
export const isAsking = Boolean(process.stdin.isTTY && process.stdout.isTTY);
/** A person sees what is printed, and not a file or another program. */
export const isShown = Boolean(process.stdout.isTTY);
