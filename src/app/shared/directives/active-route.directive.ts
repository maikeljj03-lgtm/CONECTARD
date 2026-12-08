import { DestroyRef, Directive, ElementRef, Input, OnInit, Renderer2, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter } from 'rxjs';

/**
 * Marca un enlace del menú como activo (clase is-active y aria-current) si la ruta actual empieza por
 * la indicada. Reemplaza a routerLinkActive en las barras: cada página de Ionic tiene su propia barra
 * y con routerLinkActive la de Explorar se quedaba marcando la pestaña anterior.
 */
@Directive({ selector: '[appActiveRoute]', standalone: false })
export class ActiveRouteDirective implements OnInit {
  private readonly router = inject(Router);
  private readonly element = inject(ElementRef<HTMLElement>);
  private readonly renderer = inject(Renderer2);
  private readonly destroyRef = inject(DestroyRef);

  @Input({ required: true }) appActiveRoute!: string;

  ngOnInit(): void {
    this.update();
    this.router.events
      .pipe(filter((event) => event instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.update());
  }

  private update(): void {
    const path = this.router.url.split(/[?#]/)[0];
    const prefix = this.appActiveRoute;
    const active = path === prefix || path.startsWith(prefix + '/');
    const element = this.element.nativeElement;
    if (active) {
      this.renderer.addClass(element, 'is-active');
      this.renderer.setAttribute(element, 'aria-current', 'page');
    } else {
      this.renderer.removeClass(element, 'is-active');
      this.renderer.removeAttribute(element, 'aria-current');
    }
  }
}
