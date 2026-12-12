import { Injectable } from '@nestjs/common';
import { Storage } from '@qrprint/db';

@Injectable()
export class StorageService extends Storage {
  constructor() {
    super();
  }
}
