import type { NamingRule } from "../types.js";

/** Reusable naming rules shared across the service catalog. */
export const nonEmpty: NamingRule = {
  id: "non-empty",
  description: "Handle must not be empty.",
  test: (n) => n.trim().length > 0,
};

export const minLength = (min: number): NamingRule => ({
  id: `min-length-${min}`,
  description: `Handle must be at least ${min} characters.`,
  test: (n) => n.trim().length >= min,
});

export const maxLength = (max: number): NamingRule => ({
  id: `max-length-${max}`,
  description: `Handle must be at most ${max} characters.`,
  test: (n) => n.trim().length <= max,
});

export const alnum: NamingRule = {
  id: "charset-alnum",
  description: "Handle may only contain letters and numbers.",
  test: (n) => /^[A-Za-z0-9]+$/.test(n.trim()),
};

export const alnumUnderscore: NamingRule = {
  id: "charset-alnum-underscore",
  description: "Handle may only contain letters, numbers, and underscores.",
  test: (n) => /^[A-Za-z0-9_]+$/.test(n.trim()),
};

export const alnumDashUnderscore: NamingRule = {
  id: "charset-alnum-dash-underscore",
  description: "Handle may only contain letters, numbers, dashes, and underscores.",
  test: (n) => /^[A-Za-z0-9_-]+$/.test(n.trim()),
};

export const alnumDotUnderscore: NamingRule = {
  id: "charset-alnum-dot-underscore",
  description: "Handle may only contain letters, numbers, dots, and underscores.",
  test: (n) => /^[A-Za-z0-9._]+$/.test(n.trim()),
};

export const alnumDashDotUnderscore: NamingRule = {
  id: "charset-alnum-dash-dot-underscore",
  description: "Handle may only contain letters, numbers, dots, dashes, and underscores.",
  test: (n) => /^[A-Za-z0-9._-]+$/.test(n.trim()),
};

export const noLeadingTrailingDot: NamingRule = {
  id: "no-edge-dot",
  description: "Handle must not start or end with a dot.",
  test: (n) => !/^\.|\.$/.test(n.trim()),
};
