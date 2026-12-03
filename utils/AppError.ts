// Error terkontrol yang aman ditampilkan ke client. Error lain (bug, SQL)
// selalu dibalas sebagai INTERNAL_ERROR tanpa detail.

/** Pesan error per field (dikirim sebagai `error.fields`). */
export type ErrorFields = Record<string, string>;

class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: ErrorFields | undefined;

  constructor(status: number, code: string, message: string, fields?: ErrorFields) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }

  static badRequest(message: string, fields?: ErrorFields): AppError {
    return new AppError(400, 'VALIDATION_ERROR', message, fields);
  }

  static unauthorized(message = 'Sesi tidak valid. Silakan login kembali.'): AppError {
    return new AppError(401, 'UNAUTHORIZED', message);
  }

  static forbidden(message = 'Anda tidak memiliki akses ke fitur ini.'): AppError {
    return new AppError(403, 'FORBIDDEN', message);
  }

  static notFound(message = 'Data tidak ditemukan.'): AppError {
    return new AppError(404, 'NOT_FOUND', message);
  }

  static conflict(message: string): AppError {
    return new AppError(409, 'CONFLICT', message);
  }
}

export default AppError;
