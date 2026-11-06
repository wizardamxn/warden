import { Module } from "@nestjs/common";

import { Library } from "./library.service.js";
import { Queue } from "./queue.service.js";

@Module({ providers: [Queue, Library], exports: [Queue, Library] })
export class JobsModule {}
