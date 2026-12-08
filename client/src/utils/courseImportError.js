export class CourseImportError extends Error {
  constructor(message, { code = 'COURSE_IMPORT_FAILED', cause, details } = {}) {
    super(message, { cause });
    this.name = 'CourseImportError';
    this.code = code;
    this.details = details;
  }
}
