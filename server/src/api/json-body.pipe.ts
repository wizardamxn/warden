import { BadRequestException, Injectable, type PipeTransform } from "@nestjs/common";

import { readObject, readText } from "../core/json.js";

/**
 * Reads named text fields out of a JSON body. A missing field is empty, and the
 * route's own checks deal with it. A body that isn't JSON answers 400 with problem.
 */
@Injectable()
export class JsonBody<Field extends string> implements PipeTransform<Buffer | undefined, Record<Field, string>> {
  private readonly fields: Field[];

  constructor(
    private readonly problem: string,
    ...fields: Field[]
  ) {
    this.fields = fields;
  }

  transform(body: Buffer | undefined): Record<Field, string> {
    try {
      const parsed = readObject(JSON.parse((body ?? "").toString()), "the body");
      return Object.fromEntries(this.fields.map((field) => [field, readText(parsed[field], field)])) as Record<Field, string>;
    } catch {
      throw new BadRequestException(this.problem);
    }
  }
}
