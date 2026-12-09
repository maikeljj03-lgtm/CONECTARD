import { Directive, OnDestroy, OnInit, TemplateRef, ViewContainerRef, inject } from '@angular/core';
import { Subscription } from 'rxjs';
import { RolesService } from '../../core/services/roles.service';

/**
 * Muestra el elemento a todos menos al administrador. La cuenta de administración es de gestión
 * (como en un SaaS): no usa las secciones de la comunidad (inicio, explorar, jornadas, reportar,
 * ranking, perfil). Se muestra de entrada y se oculta en cuanto se sabe que el rol es administrador.
 */
@Directive({
  selector: '[appNotAdmin]',
  standalone: false,
})
export class NotAdminDirective implements OnInit, OnDestroy {
  private readonly template = inject(TemplateRef<unknown>);
  private readonly container = inject(ViewContainerRef);
  private readonly roles = inject(RolesService);
  private subscription?: Subscription;
  private shown = false;

  ngOnInit(): void {
    this.subscription = this.roles.role$.subscribe((role) => this.render(role !== 'administrator'));
    void this.roles.currentRole().catch(() => null);
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  private render(show: boolean): void {
    if (show && !this.shown) {
      this.container.createEmbeddedView(this.template);
      this.shown = true;
    } else if (!show && this.shown) {
      this.container.clear();
      this.shown = false;
    }
  }
}
