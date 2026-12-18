// Advisory literal forms only. The resolved report handles path equivalence.
const allForms =
  ":matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression, TSImportType)";
const expressionForms = ":matches(ImportExpression, TSImportType)";
const slash = String.raw`\u002F`; // esquery's regexp parser does not accept a slash in its delimiter.
const contexts = "(?:iam|messaging|audit|notifications)";
const product =
  "^@architecture/" +
  contexts +
  "(?:$|[-/])|^@architecture/(?:mcp-resource|mcp-execution-contract|postgres-runtime|node-runtime)(?:$|/)";
const privateContract = "^@architecture/" + contexts + "/(?:src|dist)/";
const applicationAlias =
  "^#(?:accounts|authentication|access-administration|ports|events)/";
const filePatterns = ["src/**/*.{ts,tsx}"];
const ignores = ["**/*.spec.{ts,tsx}", "**/*.test.{ts,tsx}", "**/__tests__/**"];

function warnings(files, forms, pattern, message) {
  return {
    files,
    ignores,
    rules: {
      "no-restricted-syntax": [
        "warn",
        {
          selector:
            forms +
            " > Literal.source[value=/" +
            pattern.replaceAll("/", slash) +
            "/]",
          message,
        },
      ],
    },
  };
}

export const webAdvisory = [
  warnings(
    filePatterns,
    allForms,
    product,
    "Web consumes the HTTP contract, not business or infrastructure packages.",
  ),
];
export const foundationAdvisory = [
  warnings(
    filePatterns,
    allForms,
    product,
    "Foundation stays independent of business contexts and infrastructure.",
  ),
];
const adapterMessage =
  "Use an exported core contract, not its private source or output.";
export const adapterAdvisory = [
  warnings(filePatterns, allForms, privateContract, adapterMessage),
];
export const adapterExpressionAdvisory = [
  warnings(filePatterns, expressionForms, privateContract, adapterMessage),
];

const inwardMessage = "IAM domain must not import its application layer.";
export const iamDomainAdvisory = [
  warnings(
    ["src/domain/**/*.ts"],
    expressionForms,
    applicationAlias,
    inwardMessage,
  ),
  // Only here does ../application unambiguously leave the domain.
  warnings(
    ["src/domain/*.ts"],
    expressionForms,
    applicationAlias + String.raw`|^\.\./application/`,
    inwardMessage,
  ),
];
