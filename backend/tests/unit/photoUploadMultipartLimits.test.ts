import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uploadPhoto } from "../../src/middleware/upload.middleware";
import { errorHandler } from "../../src/middleware/error.middleware";

// The profile photo and business logo routes both use uploadPhoto.single("file").
const accepted = vi.fn();
const app = express();
app.post("/photo", uploadPhoto.single("file"), (req, res) => {
  accepted();
  res.json({ fileBytes: req.file?.size });
});
app.use(errorHandler);

const png = { filename: "photo.png", contentType: "image/png" };

beforeEach(() => accepted.mockClear());

describe("photo upload multipart boundaries", () => {
  it("accepts exactly one image file, which is all web and mobile send", async () => {
    const result = await request(app).post("/photo").attach("file", Buffer.from("synthetic image bytes"), png);
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ fileBytes: 21 });
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it("rejects a text field alongside the file", async () => {
    const result = await request(app).post("/photo").field("extra", "value").attach("file", Buffer.from("x"), png);
    expect(result.status).toBe(400);
    expect(["UPLOAD_TOO_MANY_FIELDS", "UPLOAD_TOO_MANY_PARTS"]).toContain(result.body.code);
    expect(accepted).not.toHaveBeenCalled();
  });

  it("rejects a second file", async () => {
    const result = await request(app)
      .post("/photo")
      .attach("file", Buffer.from("x"), png)
      .attach("file", Buffer.from("y"), png);
    expect(result.status).toBe(400);
    expect(["UPLOAD_TOO_MANY_FILES", "UPLOAD_TOO_MANY_PARTS", "UPLOAD_UNEXPECTED_FILE"]).toContain(result.body.code);
    expect(accepted).not.toHaveBeenCalled();
  });
});
