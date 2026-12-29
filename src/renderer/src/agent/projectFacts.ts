/** What the first steps of an empty chat know of its project. */
export interface ProjectFacts {
  /** The names of the files that Git says have changed. */
  changed: readonly string[];
  lastCommit: string | null;
  /** A file that tells about the project. */
  readme: string | null;
}

/** Null: nothing is known, or the folder is not trusted. */
export async function readFacts(_projectId: string): Promise<ProjectFacts | null> {
  return null;
}
