import ts from 'tsarch/node_modules/typescript';

type ModuleReference = { specifier: string; runtime: boolean };

function moduleReference(node: ts.Node | undefined, runtime: boolean): ModuleReference | undefined {
  if (!node || !ts.isStringLiteralLike(node)) return;

  return { specifier: node.text, runtime };
}

function runtimeImport(clause: ts.ImportClause | undefined): boolean {
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  const bindings = clause.namedBindings;

  if (clause.name || !bindings || ts.isNamespaceImport(bindings)) return true;

  return bindings.elements.length === 0 || bindings.elements.some((entry) => !entry.isTypeOnly);
}

function exportReference(node: ts.ExportDeclaration): ModuleReference | undefined {
  const clause = node.exportClause;
  const onlyTypes =
    clause &&
    ts.isNamedExports(clause) &&
    clause.elements.length > 0 &&
    clause.elements.every((entry) => entry.isTypeOnly);

  return moduleReference(node.moduleSpecifier, !node.isTypeOnly && !onlyTypes);
}

function callReference(node: ts.CallExpression): ModuleReference | undefined {
  const callee = node.expression;
  const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
  const isRequire = ts.isIdentifier(callee) && callee.text === 'require';

  if (!isImport && !isRequire) return;
  // shortcut: computed module names are not resolved; extend if used. This is not a security sandbox.
  return moduleReference(node.arguments[0], true);
}

function reference(node: ts.Node): ModuleReference | undefined {
  if (ts.isImportDeclaration(node)) {
    return moduleReference(node.moduleSpecifier, runtimeImport(node.importClause));
  }
  if (ts.isExportDeclaration(node)) return exportReference(node);
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
    return moduleReference(node.argument.literal, false);
  }
  if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
    return moduleReference(node.moduleReference.expression, !node.isTypeOnly);
  }

  return ts.isCallExpression(node) ? callReference(node) : undefined;
}

export function dependencies(source: ts.SourceFile): Array<ModuleReference> {
  const references: Array<ModuleReference> = [];

  function visit(node: ts.Node): void {
    const dependency = reference(node);

    if (dependency) references.push(dependency);
    ts.forEachChild(node, visit);
  }

  visit(source);

  return references;
}
