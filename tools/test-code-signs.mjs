// Checks which pasted text becomes a code block, and as which language.
//   node tools/test-code-signs.mjs
import { looksLikeCode, langBySigns, htmlIsCode } from '../src/js/code-signs.js';

const CODE = {
  javascript: [
    `const x = 5;`, `import React from 'react';`, `console.log("hi");`,
    `function App() {\n  const [n, setN] = useState(0);\n  return (\n    <button className="btn" onClick={() => setN(n + 1)}>\n      Clicked {n} times\n    </button>\n  );\n}`,
    `<div className="card">\n  <h1>{title}</h1>\n  <p>Hello</p>\n</div>`,
    `items.map((x) => x.id);\nconst save = async (id, db) => {\n  await db.save(id);\n};`,
    `fetch('/api')\n  .then((r) => r.json())\n  .then(console.log);`,
  ],
  typescript: [`interface User {\n  id: number;\n  name: string;\n}`, `export const add = (a: number, b: number): number => a + b;`],
  xml: [`<!DOCTYPE html>\n<html>\n<head><title>Hi</title></head>\n<body>\n<p>Hello world</p>\n</body>\n</html>`, `<a href="https://x.dev">Link</a>`,
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <TargetFramework>net9.0</TargetFramework>\n  </PropertyGroup>\n</Project>`],
  csharp: [
    `using System;\n\nnamespace Demo;\n\npublic class Program\n{\n    public static void Main(string[] args)\n    {\n        Console.WriteLine("Hello");\n    }\n}`,
    `[HttpGet("{id}")]\npublic async Task<IActionResult> Get(int id)\n{\n    var user = await _db.Users.FindAsync(id);\n    return user is null ? NotFound() : Ok(user);\n}`,
    `public string Name { get; set; }`, `var builder = WebApplication.CreateBuilder(args);\nvar app = builder.Build();\napp.MapGet("/", () => "Hello");\napp.Run();`,
    `using System.Linq;`,
    `app.MapGet("/orders/{id:int}", async (int id, AppDb db) =>\n{\n    var order = await db.Orders.FindAsync(id);\n    return order is null ? Results.NotFound() : Results.Ok(order);\n});`,
    `var names = users\n    .Where(u => u.Age > 18)\n    .Select(u => u.Name)\n    .ToList();`,
    `group.MapPost("/", (Todo todo) => todo);\nif (x is not null) { Save(x); }`,
  ],
  razor: [`@page "/counter"\n<h1>Counter</h1>\n<p>Count: @count</p>\n@code {\n  int count = 0;\n}`],
  vbnet: [`Module Program\n    Sub Main()\n        Dim x As Integer = 5\n        Console.WriteLine(x)\n    End Sub\nEnd Module`],
  fsharp: [`open System\n\nlet square x = x * x\n[1; 2; 3] |> List.map square |> printfn "%A"`],
  python: [`def hello(name):\n    print(f"Hello {name}")\n\nhello("Sam")`, `import numpy as np\nx = np.zeros(3)\nprint(x)`, `for i in range(3):\n    print(i)`],
  java: [`public class Main {\n  public static void main(String[] args) {\n    System.out.println("Hi");\n  }\n}`],
  cpp: [`#include <iostream>\nint main() {\n  std::cout << "Hi";\n  return 0;\n}`],
  go: [`package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}`],
  rust: [`fn main() {\n    let mut x = 5;\n    println!("{}", x);\n}`],
  sql: [`SELECT id, name\nFROM users\nWHERE age > 18\nORDER BY name`, `SELECT * FROM users WHERE id = 1`],
  json: [`{\n  "name": "canvas",\n  "version": "1.0"\n}`, `[{"a":1},{"a":2}]`],
  css: [`.card {\n  display: flex;\n  gap: 8px;\n}`, `.a { color: red; }`],
  bash: [`npm install react`, `git add .\ngit commit -m "first"\ngit push`],
  yaml: [`services:\n  web:\n    image: nginx\n    ports:\n      - "80:80"`],
  powershell: [`Get-ChildItem -Recurse | Where-Object { $_.Length -gt 1mb } | Sort-Object Length`],
  php: [`<?php\n$name = "Sam";\necho $name;`],
  swift: [`import SwiftUI\n\nstruct ContentView: View {\n    var body: some View {\n        Text("Hi")\n    }\n}`],
  kotlin: [`fun main() {\n    val x = 5\n    println(x)\n}`],
};
const WRITING = [
  'Hello', 'Buy milk', 'https://example.com', 'Call Sam at 5 (bring the keys)', 'Note: ask about the lease; then sign it.',
  'Buy milk\nBuy eggs\nBuy bread', '- one\n- two\n- three', '# Title\n\nSome text about my day.\n\n- first\n- second',
  'Name: Sam\nAge: 31\nCity: Cairo', 'Meeting notes\n\nWe agreed to ship on Friday; Sam writes the docs.\nNext: the pricing page.',
  'Let me know if this works for you.', 'Import the photos from the camera', 'Select a gift from the shop', 'The class starts at 9:\nbring a pen\nbring paper',
  'Dear team,\nThank you for the work this week (it was a lot).\nSee you on Monday!', '1. Mix flour and water\n2. Wait 30 minutes\n3. Bake at 220',
  'git is hard to learn', 'function follows form', 'a = b in most cases', '10:00 Breakfast\n11:00 Museum\n13:00 Lunch', '["not json', '12, 14, 16',
  'What I like about C#:\nit is strongly typed\nit has good tools', 'مرحبا، كيف حالك؟\nأنا بخير', 'Price = 20\nTax = 3', 'Cost: $5;\nTotal: $15;',
];

let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.log('FAIL', what); } };
let n = 0;
for (const [lang, list] of Object.entries(CODE)) {
  for (const s of list) {
    n += 2;
    check(looksLikeCode(s), `not seen as code: ${JSON.stringify(s.slice(0, 70))}`);
    const got = langBySigns(s);
    check(got === lang, `${lang} seen as ${got || 'unknown'}: ${JSON.stringify(s.slice(0, 70))}`);
  }
}
for (const s of WRITING) { n++; check(!looksLikeCode(s), `seen as code: ${JSON.stringify(s.slice(0, 70))}`); }
n += 4;
check(htmlIsCode('<meta charset="utf-8"><pre><code>x = 1</code></pre>'), 'pre');
check(htmlIsCode('<div style="color: #ccc;font-family: Consolas, monospace;"><div>x</div></div>'), 'editor html');
check(!htmlIsCode('<p>Use <code>x</code> here</p>'), 'inline code');
check(!htmlIsCode('<table><tr><td>1</td></tr></table>'), 'table');
console.log(bad ? `${bad} of ${n} failed` : `All ${n} checks passed`);
process.exit(bad ? 1 : 0);
