import express, { type RequestHandler } from "express";
import { HttpError } from "./errors.ts";

const parseJson = express.json({
  limit: "100kb",
  verify(_request, _response, body) {
    // The parser would otherwise turn a zero-byte body into {}.
    if (body.length === 0) {
      throw new HttpError("INVALID_INPUT");
    }
  },
});

// Mount only on routes that require a JSON body. Modules validate its fields.
export const readJson: RequestHandler = (request, response, next) => {
  const contentType = request.is("application/json");
  if (contentType !== "application/json") {
    next(
      new HttpError(
        contentType === null ? "INVALID_INPUT" : "UNSUPPORTED_MEDIA",
      ),
    );
    return;
  }

  parseJson(request, response, (error?: unknown) => {
    // Trust parser statuses only inside the parser callback. Its error may
    // contain raw request data, so create a fresh public error.
    if (error && typeof error === "object" && "status" in error) {
      if (error.status === 415) {
        next(new HttpError("UNSUPPORTED_MEDIA"));
        return;
      }
      if (error.status === 400 || error.status === 413) {
        next(new HttpError("INVALID_INPUT"));
        return;
      }
    }
    next(error);
  });
};
