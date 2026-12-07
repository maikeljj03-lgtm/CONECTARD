import { ChangeDetectorRef, Directive, Input, OnChanges, OnDestroy, OnInit, TemplateRef, ViewContainerRef, inject } from '@angular/core';
import { Subscription, skip } from 'rxjs';
import type { Permission } from '../../core/constants/permissions';
import { RolesService } from '../../core/services/roles.service';

/**
 * Muestra un bloque solo si el rol actual tiene el permiso (RF-03):
 *   <a *appCan="'users.manage'" routerLink="/admin">Administración</a>
 * Solo oculta la opción; el permiso real lo comprueba la base de datos.
 */
@Directive({
  selector: '[appCan]',
  standalone: false,
})
export class CanDirective implements OnChanges, OnInit, OnDestroy {
  private readonly template = inject(TemplateRef<unknown>);
  private readonly container = inject(ViewContainerRef);
  private readonly roles = inject(RolesService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private shown = false;
  private check = 0;

  private subscription?: Subscription;

  @Input({ required: true }) appCan!: Permission;

  /** Si el rol cambia con la sesión abierta (por ejemplo, la aprobaron como ONG), el menú se actualiza solo. */
  ngOnInit(): void {
    this.subscription = this.roles.role$.pipe(skip(1)).subscribe(() => void this.ngOnChanges());
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  async ngOnChanges(): Promise<void> {
    const current = ++this.check;
    const allowed = await this.roles.can(this.appCan);
    if (current !== this.check) return; // llegó otra comprobación más reciente
    if (allowed && !this.shown) {
      this.container.createEmbeddedView(this.template);
      this.shown = true;
    } else if (!allowed && this.shown) {
      this.container.clear();
      this.shown = false;
    }
    this.changeDetector.markForCheck();
  }
}
