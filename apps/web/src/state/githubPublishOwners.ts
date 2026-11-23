import { useEnvironmentQuery } from "./query";
import { sourceControlEnvironment } from "./sourceControl";

type GitHubPublishOwnersRequest = Parameters<
  typeof sourceControlEnvironment.githubPublishOwners
>[0];

/** Fork: the GitHub account and organizations a publish can go to; null without a request. */
export function useGitHubPublishOwners(request: GitHubPublishOwnersRequest | null) {
  return useEnvironmentQuery(
    request === null ? null : sourceControlEnvironment.githubPublishOwners(request),
  ).data;
}
