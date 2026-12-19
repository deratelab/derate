// Only dependencies owned by this desktop project are prebundled.
export const include = [
  'vue',
  'vue-router',
  'pinia',
  'element-plus',
  '@element-plus/icons-vue'
]
export const exclude: string[] = []

// Scan current application and browser verification entries, not archived HTML.
export const entries = ['index.html', 'workbench-validation.html', 'tools/part-number-routing/*.html']
