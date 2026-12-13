// Packaged development builds use the development mode even when optimized.
const developmentFeaturesEnabled =
  import.meta.env.MODE === "development" || import.meta.env.MODE === "test";

export const chatSidebarEnabled = developmentFeaturesEnabled;
export const sidebarPullRequestIconsEnabled = developmentFeaturesEnabled;
export const projectsEnabled = developmentFeaturesEnabled;
