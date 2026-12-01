import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import type { CryptoAssetVariant } from '../models/asset';

@Injectable({ providedIn: 'root' })
export class CryptoAssetActionsService {
  private readonly sendRequests = new Subject<CryptoAssetVariant>();
  readonly sendRequested$ = this.sendRequests.asObservable();

  requestSend(asset: CryptoAssetVariant): void {
    this.sendRequests.next(asset);
  }
}
