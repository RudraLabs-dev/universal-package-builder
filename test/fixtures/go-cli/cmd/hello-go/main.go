package main

import (
	"fmt"

	"example.com/demo/go-cli/internal/greet"
)

var version = "dev"

func main() { fmt.Println(greet.Hello(), version) }
