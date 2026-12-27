// Only the style rules that Prettier cannot enforce, plus the recommended TypeScript checks.
import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['dist/**', 'build/**', 'native/build*/**', 'node_modules/**'] },
    ...tseslint.configs.recommended,
    {
        files: ['src/**/*.ts'],
        rules: {
            // every if / for / while body gets braces
            curly: ['error', 'all'],
            'max-statements-per-line': ['error', { max: 1 }],
            '@typescript-eslint/no-require-imports': 'off',
        },
    },
);
